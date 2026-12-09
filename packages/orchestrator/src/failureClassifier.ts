import { classifyGeminiError } from "@studio/shared";

export type StageFailureCode =
  | "billing_failure"
  | "billing_quota"
  | "authorization_failure"
  | "validation_failure"
  | "content_blocked"
  | "provider_failure";

export interface StageFailureClass {
  /** Monitor key of the provider that most likely caused the failure. */
  provider: string;
  code: StageFailureCode;
  /** True when retrying the same stage a little later can plausibly succeed. */
  retryable: boolean;
}

type ErrorLike = {
  message?: unknown;
  name?: unknown;
  provider?: unknown;
  metadata?: Record<string, unknown>;
  cause?: unknown;
  code?: unknown;
};

/** Collect message, provider metadata and causes into one searchable text blob. */
function collect(error: unknown, depth = 0): { text: string; status: number | null; kind: string | null; provider: string | null } {
  if (!error || typeof error !== "object" || depth > 4) {
    return { text: error == null ? "" : String(error), status: null, kind: null, provider: null };
  }
  const e = error as ErrorLike;
  const parts: string[] = [];
  if (typeof e.name === "string") parts.push(e.name);
  if (typeof e.message === "string") parts.push(e.message);
  if (typeof e.code === "string") parts.push(e.code);
  const meta = e.metadata ?? {};
  if (typeof meta.raw === "string") parts.push(meta.raw);
  if (typeof meta.url === "string") parts.push(meta.url);
  let status = typeof meta.status === "number" ? meta.status : null;
  let kind = typeof meta.kind === "string" ? meta.kind : null;
  let provider = typeof e.provider === "string" && e.provider ? e.provider : null;
  if (e.cause) {
    const inner = collect(e.cause, depth + 1);
    if (inner.text) parts.push(inner.text);
    status ??= inner.status;
    kind ??= inner.kind;
    provider ??= inner.provider;
  }
  return { text: parts.join("\n"), status, kind, provider };
}

function providerFromText(lower: string): string {
  if (lower.includes("elevenlabs") || lower.includes("eleven labs")) return "elevenlabs";
  if (lower.includes("heygen")) return "heygen";
  if (lower.includes("runway")) return "runway";
  if (lower.includes("fal.run") || lower.includes("fal.ai") || lower.includes("fal-ai") || lower.includes("fal.media")) return "fal";
  if (lower.includes("redis")) return "redis";
  if (lower.includes("storage.googleapis") || /\bgcs\b/.test(lower)) return "gcs";
  return "gemini";
}

const TRANSIENT_PATTERNS = [
  /\bhttp (500|502|503|504)\b/,
  /"code":\s*(500|502|503|504)\b/,
  /^(500|502|503|504)\s/m,
  /\bunavailable\b/,
  /overloaded/,
  /deadline exceeded|deadline_exceeded/,
  /timed? ?out|timeout/,
  /aborted|aborterror/,
  /econnreset|econnrefused|etimedout|eai_again|enotfound|socket hang up|fetch failed|network error|other side closed/,
  /internal error|internal_error|"status":\s*"internal"/,
  /try again later/
];

/**
 * Decide what a stage failure means for retries, alerts and the funds gate.
 * Providers wrap API errors in a translated customer message, so the raw response
 * in `metadata.raw` and the HTTP status are checked, not only `message`.
 */
export function classifyStageFailure(error: unknown): StageFailureClass {
  const collected = collect(error);
  const { text, kind, provider: declared } = collected;
  const lower = text.toLowerCase();
  const fromText = /\bhttp (\d{3})\b/.exec(lower) ?? /^(\d{3})\s/m.exec(lower);
  const status = collected.status ?? (fromText ? Number(fromText[1]) : null);
  const provider = (declared ?? providerFromText(lower)).toLowerCase();

  if (/zoderror|invalid stage input|"code":\s*"too_(big|small)"|"code":\s*"invalid_type"/.test(lower)) {
    // Model output that broke the schema (e.g. a scene too long) usually passes on a fresh generation.
    return { provider, code: "validation_failure", retryable: true };
  }
  if (kind === "content_policy_violation" || /content_blocked|input blocked|content_policy_violation|safety filter|real people's names/.test(lower)) {
    return { provider, code: "content_blocked", retryable: false };
  }

  const geminiKind = kind === "billing_quota" || kind === "rate_limit" || kind === "auth"
    ? kind
    : classifyGeminiError(lower, status ?? undefined);
  const providerBilling =
    status === 402 ||
    /insufficient_credit|insufficient credit|exhausted balance|user is locked|payment_required|paid_plan_required|quota_exceeded.*plan/.test(lower);
  if (geminiKind === "billing_quota" || providerBilling) {
    return { provider, code: "billing_failure", retryable: false };
  }
  if (geminiKind === "auth" || status === 401 || status === 403) {
    return { provider, code: "authorization_failure", retryable: false };
  }
  if (geminiKind === "rate_limit" || status === 429) {
    return { provider, code: "billing_quota", retryable: true };
  }
  if ((status !== null && status >= 500) || TRANSIENT_PATTERNS.some((re) => re.test(lower))) {
    return { provider, code: "provider_failure", retryable: true };
  }
  if (status !== null && status >= 400 && status < 500) {
    return { provider, code: "provider_failure", retryable: false };
  }
  // Unknown errors keep the previous behaviour (cheap stages retry).
  return { provider, code: "provider_failure", retryable: true };
}
