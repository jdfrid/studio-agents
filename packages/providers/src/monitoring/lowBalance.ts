import {
  NARRATION_CHARS_PER_STANDARD_VIDEO,
  STANDARD_VIDEO_SECONDS,
  meterVideos,
  usdPerSecondForProvider
} from "@studio/shared";

/** Vendors whose balance or quota the worker can read and warn on. */
export const LOW_BALANCE_VENDORS = ["heygen", "fal", "runway", "elevenlabs", "zernio"] as const;

export type LowBalanceVendor = (typeof LOW_BALANCE_VENDORS)[number];

/**
 * Paid vendors this repo calls that do not expose a balance or credit balance
 * on the API key the app already has. Listed so the dry-run can print them.
 */
export const UNMETERED_VENDORS: ReadonlyArray<{ vendor: string; reason: string }> = [
  {
    vendor: "Gemini / Veo / Omni",
    reason: "Google does not return prepaid balance for an API key. The monitor only learns the account is empty after a request fails."
  },
  {
    vendor: "Google Cloud Storage",
    reason: "Billed by usage. The Storage API has no wallet balance."
  },
  {
    vendor: "OpenAI",
    reason: "GET /v1/models checks the key only. Billing balance needs a separate admin key this app does not use."
  },
  {
    vendor: "Anthropic",
    reason: "No public balance endpoint for a standard API key."
  },
  {
    vendor: "xAI",
    reason: "GET /v1/models checks the key only. No billing balance on that call."
  },
  {
    vendor: "Creem",
    reason: "Customer checkout and moderation. The API does not return a prepaid vendor balance."
  },
  {
    vendor: "Shotstack",
    reason: "No balance endpoint that can be called without starting a render."
  },
  {
    vendor: "Pexels",
    reason: "The curated-photo check confirms the key. It does not return a wallet."
  },
  {
    vendor: "Freesound",
    reason: "No billing balance on the API used here."
  }
];

const VENDOR_LABEL: Record<LowBalanceVendor, string> = {
  heygen: "HeyGen",
  fal: "fal.ai",
  runway: "Runway",
  elevenlabs: "ElevenLabs",
  zernio: "Zernio"
};

const BILLING_URL: Record<LowBalanceVendor, string> = {
  heygen: "https://app.heygen.com/settings/billing",
  fal: "https://fal.ai/dashboard/billing",
  runway: "https://dev.runwayml.com/",
  elevenlabs: "https://elevenlabs.io/app/subscription",
  zernio: "https://zernio.com/dashboard"
};

/** USD line for a 30-second video. HeyGen's incident on 2026-12-10 was $0.38 left against a $0.60 clip. */
const DEFAULT_USD: Record<"heygen" | "fal" | "runway" | "zernio", number> = {
  heygen: 5,
  fal: 5,
  runway: 5,
  zernio: 5
};

/** Credit wallets (HeyGen subscription or enterprise credits, not dollars). */
const DEFAULT_HEYGEN_CREDITS = 300;

/** About ten 30-second narrations (450 characters each). */
const DEFAULT_ELEVENLABS_CHARS = NARRATION_CHARS_PER_STANDARD_VIDEO * 10;

export interface LowBalanceReading {
  provider: string;
  value: number | null;
  unit?: string | null;
  metricType: string;
  healthy: boolean;
  billingUrl?: string | null;
}

export interface LowBalanceDecision {
  provider: LowBalanceVendor;
  vendorLabel: string;
  remaining: number;
  unit: string;
  remainingLabel: string;
  threshold: number;
  thresholdLabel: string;
  videosRemaining: number | null;
  videoSeconds: number | null;
  costPerVideoUsd: number | null;
  billingUrl: string;
  /** Calendar day in BALANCE_WARN_TIMEZONE. One email per vendor per this day. */
  day: string;
}

export function isLowBalanceVendor(provider: string): provider is LowBalanceVendor {
  return (LOW_BALANCE_VENDORS as readonly string[]).includes(provider.toLowerCase());
}

export function vendorLabel(provider: string): string {
  const key = provider.toLowerCase();
  return isLowBalanceVendor(key) ? VENDOR_LABEL[key] : provider;
}

export function balanceWarningsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.BALANCE_WARN?.trim().toLowerCase();
  if (!raw) return true;
  return !["0", "false", "off", "no"].includes(raw);
}

export function balanceWarningTimeZone(env: NodeJS.ProcessEnv = process.env): string {
  const zone = env.BALANCE_WARN_TIMEZONE?.trim() || "Asia/Jerusalem";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
    return zone;
  } catch {
    return "Asia/Jerusalem";
  }
}

/** YYYY-MM-DD in the warning timezone. */
export function balanceWarningDay(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
}

export function warnedDayFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const day = (metadata as { warnedDay?: unknown }).warnedDay;
  return typeof day === "string" && day.trim() ? day : null;
}

/**
 * What to do with the low-balance alert after a poll.
 * A failed read leaves the alert alone. A still-low balance stays open even when today's email was already sent.
 */
export type LowBalanceAlertAction = "resolve" | "send" | "keep_open" | "leave";

export function lowBalanceAlertAction(
  decision: LowBalanceDecision | null,
  warnedDay: string | null,
  readingHealthy: boolean
): LowBalanceAlertAction {
  if (!readingHealthy) return "leave";
  if (!decision) return "resolve";
  return warnedDay === decision.day ? "keep_open" : "send";
}

function readNumber(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function unitKind(unit: string | null | undefined): "usd" | "credits" | "characters" | "other" {
  const normalized = (unit ?? "").trim().toLowerCase();
  if (normalized === "usd" || normalized.startsWith("usd")) return "usd";
  if (normalized.includes("character")) return "characters";
  if (normalized.includes("credit")) return "credits";
  return "other";
}

export interface BalanceThresholdLine {
  provider: LowBalanceVendor;
  unit: "usd" | "credits" | "characters";
  /** At or below this, the vendor is low. Same numbers as the daily warning email. */
  warning: number;
  /** Empty wallet. A live balance at or below this is critical. */
  critical: number;
}

/** Every warning line the worker can email on, including both HeyGen units. */
export function serverBalanceThresholds(env: NodeJS.ProcessEnv = process.env): BalanceThresholdLine[] {
  return [
    {
      provider: "heygen",
      unit: "usd",
      warning: readNumber(env, "BALANCE_WARN_HEYGEN_USD", DEFAULT_USD.heygen),
      critical: 0
    },
    {
      provider: "heygen",
      unit: "credits",
      warning: readNumber(env, "BALANCE_WARN_HEYGEN_CREDITS", DEFAULT_HEYGEN_CREDITS),
      critical: 0
    },
    { provider: "fal", unit: "usd", warning: readNumber(env, "BALANCE_WARN_FAL_USD", DEFAULT_USD.fal), critical: 0 },
    {
      provider: "runway",
      unit: "usd",
      warning: readNumber(env, "BALANCE_WARN_RUNWAY_USD", DEFAULT_USD.runway),
      critical: 0
    },
    {
      provider: "zernio",
      unit: "usd",
      warning: readNumber(env, "BALANCE_WARN_ZERNIO_USD", DEFAULT_USD.zernio),
      critical: 0
    },
    {
      provider: "elevenlabs",
      unit: "characters",
      warning: readNumber(env, "BALANCE_WARN_ELEVENLABS_CHARS", DEFAULT_ELEVENLABS_CHARS),
      critical: 0
    }
  ];
}

/**
 * The warning line that applies to this reading's unit.
 * Null when this vendor has no balance API, or the unit is not one we warn on.
 */
export function balanceThresholdLine(
  provider: string,
  unit: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): BalanceThresholdLine | null {
  const key = provider.toLowerCase();
  if (!isLowBalanceVendor(key)) return null;
  const line = thresholdFor(key, unitKind(unit), env);
  if (!line) return null;
  return { provider: key, unit: line.kind, warning: line.threshold, critical: 0 };
}

function thresholdFor(
  provider: LowBalanceVendor,
  kind: "usd" | "credits" | "characters" | "other",
  env: NodeJS.ProcessEnv
): { threshold: number; kind: "usd" | "credits" | "characters" } | null {
  if (kind === "usd" && provider !== "elevenlabs") {
    const key = `BALANCE_WARN_${provider.toUpperCase()}_USD`;
    return { threshold: readNumber(env, key, DEFAULT_USD[provider]), kind: "usd" };
  }
  if (kind === "credits" && provider === "heygen") {
    return { threshold: readNumber(env, "BALANCE_WARN_HEYGEN_CREDITS", DEFAULT_HEYGEN_CREDITS), kind: "credits" };
  }
  if (kind === "characters" && provider === "elevenlabs") {
    return {
      threshold: readNumber(env, "BALANCE_WARN_ELEVENLABS_CHARS", DEFAULT_ELEVENLABS_CHARS),
      kind: "characters"
    };
  }
  return null;
}

function formatUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

function remainingLabel(value: number, kind: "usd" | "credits" | "characters"): string {
  if (kind === "usd") return `${formatUsd(value)} USD`;
  if (kind === "characters") return `${Math.round(value)} characters`;
  return `${value} credits`;
}

function thresholdLabel(value: number, kind: "usd" | "credits" | "characters"): string {
  if (kind === "usd") return formatUsd(value);
  if (kind === "characters") return `${Math.round(value)} characters`;
  return `${value} credits`;
}

/**
 * Decide whether this reading should produce a low-balance email.
 * Null means the vendor is fine, not metered, or the check is turned off.
 */
export function evaluateLowBalance(
  reading: LowBalanceReading,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date()
): LowBalanceDecision | null {
  if (!balanceWarningsEnabled(env)) return null;
  const provider = reading.provider.toLowerCase();
  if (!isLowBalanceVendor(provider)) return null;
  if (!reading.healthy || reading.value === null || !Number.isFinite(reading.value)) return null;
  if (reading.metricType !== "BALANCE" && reading.metricType !== "QUOTA") return null;
  const kind = unitKind(reading.unit);
  const line = thresholdFor(provider, kind, env);
  if (!line) return null;
  if (reading.value > line.threshold) return null;

  const billingUrl = reading.billingUrl?.trim() || BILLING_URL[provider];
  let videosRemaining: number | null = null;
  let videoSeconds: number | null = null;
  let costPerVideoUsd: number | null = null;
  if (line.kind === "usd") {
    const rate = usdPerSecondForProvider(provider).usdPerSecond;
    const meter = meterVideos({ balance: reading.value, unit: "USD", usdPerSecond: rate });
    videosRemaining = meter.videosRemaining;
    videoSeconds = meter.videoSeconds;
    costPerVideoUsd = meter.costPerVideoUsd;
  } else if (line.kind === "characters") {
    const meter = meterVideos({ balance: reading.value, unit: "characters", usdPerSecond: null });
    videosRemaining = meter.videosRemaining;
    videoSeconds = meter.videoSeconds;
  }

  return {
    provider,
    vendorLabel: VENDOR_LABEL[provider],
    remaining: reading.value,
    unit: reading.unit?.trim() || line.kind,
    remainingLabel: remainingLabel(reading.value, line.kind),
    threshold: line.threshold,
    thresholdLabel: thresholdLabel(line.threshold, line.kind),
    videosRemaining,
    videoSeconds,
    costPerVideoUsd,
    billingUrl,
    day: balanceWarningDay(now, balanceWarningTimeZone(env))
  };
}

export function lowBalanceEmail(decision: LowBalanceDecision): { subject: string; text: string } {
  const subject = `Low balance warning: ${decision.vendorLabel}`;
  const coverage = coverageLine(decision);
  const lines = [
    `${decision.vendorLabel} is at or below its warning line.`,
    `Remaining: ${decision.remainingLabel}.`,
    coverage,
    `Warning threshold: ${decision.thresholdLabel}.`,
    `Add funds: ${decision.billingUrl}`,
    "Top up before customers are blocked. This email is sent at most once per day while the balance stays this low."
  ].filter((line): line is string => Boolean(line));
  return { subject, text: lines.join("\n") };
}

function coverageLine(decision: LowBalanceDecision): string {
  if (decision.costPerVideoUsd !== null && decision.videosRemaining !== null && decision.videoSeconds !== null) {
    const noun = decision.videosRemaining === 1 ? "video" : "videos";
    return `A ${decision.videoSeconds}-second video costs about ${formatUsd(decision.costPerVideoUsd)}, so this covers about ${decision.videosRemaining} ${noun}.`;
  }
  if (decision.videosRemaining !== null && decision.unit.toLowerCase().includes("character")) {
    const noun = decision.videosRemaining === 1 ? "narration" : "narrations";
    return `A ${STANDARD_VIDEO_SECONDS}-second narration uses about ${NARRATION_CHARS_PER_STANDARD_VIDEO} characters, so this covers about ${decision.videosRemaining} ${noun}.`;
  }
  return "";
}

export function heygenApiBase(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.HEYGEN_API_BASE?.trim();
  return (raw || "https://api.heygen.com").replace(/\/$/, "");
}

/** Current HeyGen account call. /v2/user/remaining_quota reached sunset on 2026-10-31. */
export function heygenBalanceUrl(env: NodeJS.ProcessEnv = process.env): string {
  return `${heygenApiBase(env)}/v3/users/me`;
}

export function zernioApiBase(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.ZERNIO_API_BASE?.trim();
  return (raw || "https://zernio.com/api/v1").replace(/\/$/, "");
}

export interface ZernioBalanceParse {
  applicable: boolean;
  value: number | null;
  unit?: string;
  metricType: "BALANCE" | "BILLING_HEALTH";
  details: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function minorAmount(value: unknown): number | null {
  const record = asRecord(value);
  return record && typeof record.amountMinor === "number" ? record.amountMinor : null;
}

/**
 * Zernio v1 GET /balance returns spendableCents when balanceBilling is true.
 * v2 GET /billing/credits returns credit buckets; all-zero with no prepaid flag is not a balance.
 */
export function parseZernioBalance(body: unknown): ZernioBalanceParse {
  const root = unwrapZernio(body);
  if (root.balanceBilling === true) {
    const spendable = typeof root.spendableCents === "number" ? root.spendableCents : null;
    const available = typeof root.availableCents === "number" ? root.availableCents : null;
    const cents = spendable ?? available;
    return {
      applicable: cents !== null,
      value: cents === null ? null : cents / 100,
      unit: cents === null ? undefined : "USD",
      metricType: cents === null ? "BILLING_HEALTH" : "BALANCE",
      details: {
        balanceBilling: true,
        spendableCents: spendable,
        availableCents: available,
        currency: typeof root.currency === "string" ? root.currency : "usd"
      }
    };
  }

  const recurring = minorAmount(root.recurringCreditRemaining);
  const oneTime = minorAmount(root.oneTimeCreditRemaining);
  if (recurring !== null || oneTime !== null) {
    const cents = (recurring ?? 0) + (oneTime ?? 0);
    if (cents === 0) {
      return {
        applicable: false,
        value: null,
        metricType: "BILLING_HEALTH",
        details: {
          balanceUnavailableReason:
            "Zernio returned zero credits without prepaid balance billing. That is the response for an account that is not on a credit balance.",
          recurringCreditRemainingCents: recurring,
          oneTimeCreditRemainingCents: oneTime
        }
      };
    }
    return {
      applicable: true,
      value: cents / 100,
      unit: "USD",
      metricType: "BALANCE",
      details: {
        recurringCreditRemainingCents: recurring,
        oneTimeCreditRemainingCents: oneTime
      }
    };
  }

  return {
    applicable: false,
    value: null,
    metricType: "BILLING_HEALTH",
    details: {
      balanceBilling: root.balanceBilling === false ? false : null,
      balanceUnavailableReason:
        "Zernio did not return a prepaid balance. Cross-posting on a plan without balance billing is not warned."
    }
  };
}

function unwrapZernio(body: unknown): Record<string, unknown> {
  const record = asRecord(body) ?? {};
  const nested = asRecord(record.data);
  if (!nested) return record;
  const looksNested =
    typeof nested.availableCents === "number" ||
    typeof nested.spendableCents === "number" ||
    "balanceBilling" in nested ||
    nested.recurringCreditRemaining != null ||
    nested.oneTimeCreditRemaining != null;
  return looksNested ? nested : record;
}

export interface ZernioFetchResult {
  status: number;
  body: unknown;
  url: string;
}

export interface ZernioMonitorFields {
  metricType: "BALANCE" | "BILLING_HEALTH";
  value: number | null;
  unit?: string;
  healthy: boolean;
  operationalStatus: "HEALTHY" | "DEGRADED";
  details: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * A 2xx with no prepaid balance is healthy and unmetered.
 * Any other HTTP status is a failed reading so a previous error is not cleared.
 */
export function zernioReadingFromFetch(result: ZernioFetchResult): ZernioMonitorFields {
  const parsed = parseZernioBalance(result.body);
  const httpOk = result.status >= 200 && result.status < 300;
  const shared = { ...parsed.details, httpStatus: result.status, url: result.url, configured: true };
  if (!httpOk) {
    return {
      metricType: "BILLING_HEALTH",
      value: null,
      healthy: false,
      operationalStatus: "DEGRADED",
      details: shared,
      errorCode: `http_${result.status}`,
      errorMessage: `Zernio balance request failed (HTTP ${result.status})`
    };
  }
  const metered = parsed.applicable && parsed.value !== null;
  return {
    metricType: metered ? "BALANCE" : "BILLING_HEALTH",
    value: metered ? parsed.value : null,
    unit: metered ? parsed.unit : undefined,
    healthy: true,
    operationalStatus: "HEALTHY",
    details: shared
  };
}

/** v1 team balance, then v2 credit buckets if that path is missing. */
export async function fetchZernioBalance(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<ZernioFetchResult> {
  const key = env.ZERNIO_API_KEY?.trim() ?? "";
  const headers = { Authorization: `Bearer ${key}`, accept: "application/json" };
  const primary = `${zernioApiBase(env)}/balance`;
  const first = await fetchImpl(primary, { headers });
  const firstBody = await first.json().catch(() => ({}));
  if (first.status !== 404) return { status: first.status, body: firstBody, url: primary };
  const fallback = "https://api.zernio.com/v2/billing/credits";
  const second = await fetchImpl(fallback, { headers });
  const secondBody = await second.json().catch(() => ({}));
  return { status: second.status, body: secondBody, url: fallback };
}
