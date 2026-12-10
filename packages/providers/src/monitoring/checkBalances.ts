/**
 * Dry-run: read each paid vendor balance the worker already knows how to read.
 * Prints the numbers and whether a low-balance email would be sent. Does not send mail
 * unless --send is passed.
 *
 *   pnpm balance:check
 *   pnpm balance:check -- --send
 */
import { parseFalBilling, parseHeygenBilling, parseRunwayOrganization } from "./index.js";
import {
  UNMETERED_VENDORS,
  evaluateLowBalance,
  fetchZernioBalance,
  heygenBalanceUrl,
  lowBalanceEmail,
  parseZernioBalance,
  type LowBalanceDecision
} from "./lowBalance.js";

interface Probe {
  vendor: string;
  provider: string;
  configured: boolean;
  ok: boolean;
  httpStatus?: number;
  remaining?: number | null;
  unit?: string | null;
  metricType?: string;
  videosRemaining?: number | null;
  costPerVideoUsd?: number | null;
  wouldWarn: boolean;
  subject?: string;
  text?: string;
  detail?: string;
}

async function readJson(url: string, headers: Record<string, string>): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, { headers });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

function fromDecision(probe: Probe, decision: LowBalanceDecision | null): Probe {
  if (!decision) return probe;
  const email = lowBalanceEmail(decision);
  return {
    ...probe,
    videosRemaining: decision.videosRemaining,
    costPerVideoUsd: decision.costPerVideoUsd,
    wouldWarn: true,
    subject: email.subject,
    text: email.text
  };
}

async function probeHeygen(): Promise<Probe> {
  const key = process.env.HEYGEN_API_KEY?.trim();
  const base: Probe = { vendor: "HeyGen", provider: "heygen", configured: Boolean(key), ok: false, wouldWarn: false };
  if (!key) return { ...base, detail: "HEYGEN_API_KEY is not set" };
  const url = heygenBalanceUrl();
  const { status, body } = await readJson(url, { "X-Api-Key": key, accept: "application/json" });
  const parsed = parseHeygenBilling(body);
  const probe: Probe = {
    ...base,
    ok: status >= 200 && status < 300 && parsed.value !== null,
    httpStatus: status,
    remaining: parsed.value,
    unit: parsed.unit ?? null,
    metricType: parsed.metricType,
    detail: status >= 200 && status < 300 ? undefined : `HTTP ${status}`
  };
  if (!probe.ok) return probe;
  return fromDecision(probe, evaluateLowBalance({ provider: "heygen", ...parsed, healthy: true }));
}

async function probeFal(): Promise<Probe> {
  const key = process.env.FAL_API_KEY?.trim();
  const base: Probe = { vendor: "fal.ai", provider: "fal", configured: Boolean(key), ok: false, wouldWarn: false };
  if (!key) return { ...base, detail: "FAL_API_KEY is not set" };
  const { status, body } = await readJson("https://api.fal.ai/v1/account/billing?expand=credits", {
    Authorization: `Key ${key}`
  });
  const parsed = parseFalBilling(body);
  const probe: Probe = {
    ...base,
    ok: status >= 200 && status < 300 && parsed.value !== null,
    httpStatus: status,
    remaining: parsed.value,
    unit: parsed.unit ?? null,
    metricType: "BALANCE",
    detail:
      parsed.value === null
        ? "fal did not return credits.current_balance. The key needs billing:usage:read."
        : undefined
  };
  if (!probe.ok || parsed.value === null) return probe;
  return fromDecision(
    probe,
    evaluateLowBalance({ provider: "fal", metricType: "BALANCE", value: parsed.value, unit: parsed.unit, healthy: true })
  );
}

async function probeRunway(): Promise<Probe> {
  const key = process.env.RUNWAYML_API_SECRET?.trim() || process.env.RUNWAY_API_KEY?.trim();
  const base: Probe = { vendor: "Runway", provider: "runway", configured: Boolean(key), ok: false, wouldWarn: false };
  if (!key) return { ...base, detail: "RUNWAYML_API_SECRET is not set" };
  const root = (process.env.RUNWAY_API_BASE?.trim() || "https://api.dev.runwayml.com").replace(/\/$/, "");
  const { status, body } = await readJson(`${root}/v1/organization`, {
    Authorization: `Bearer ${key}`,
    "X-Runway-Version": "2024-11-06"
  });
  const parsed = parseRunwayOrganization(body);
  const probe: Probe = {
    ...base,
    ok: status >= 200 && status < 300 && parsed.value !== null,
    httpStatus: status,
    remaining: parsed.value,
    unit: "USD",
    metricType: "BALANCE",
    detail: parsed.value === null ? `HTTP ${status}, no creditBalance` : undefined
  };
  if (!probe.ok || parsed.value === null) return probe;
  return fromDecision(
    probe,
    evaluateLowBalance({ provider: "runway", metricType: "BALANCE", value: parsed.value, unit: "USD", healthy: true })
  );
}

async function probeElevenLabs(): Promise<Probe> {
  const key = process.env.ELEVENLABS_API_KEY?.trim();
  const base: Probe = {
    vendor: "ElevenLabs",
    provider: "elevenlabs",
    configured: Boolean(key),
    ok: false,
    wouldWarn: false
  };
  if (!key) return { ...base, detail: "ELEVENLABS_API_KEY is not set" };
  const { status, body } = await readJson("https://api.elevenlabs.io/v1/user/subscription", { "xi-api-key": key });
  const record = body && typeof body === "object" ? (body as { character_limit?: unknown; character_count?: unknown }) : {};
  const remaining =
    typeof record.character_limit === "number" && typeof record.character_count === "number"
      ? record.character_limit - record.character_count
      : null;
  const probe: Probe = {
    ...base,
    ok: status >= 200 && status < 300 && remaining !== null,
    httpStatus: status,
    remaining,
    unit: "characters",
    metricType: "QUOTA",
    detail: remaining === null ? `HTTP ${status}, no character quota` : undefined
  };
  if (!probe.ok || remaining === null) return probe;
  return fromDecision(
    probe,
    evaluateLowBalance({
      provider: "elevenlabs",
      metricType: "QUOTA",
      value: remaining,
      unit: "characters",
      healthy: true
    })
  );
}

async function probeZernio(): Promise<Probe> {
  const key = process.env.ZERNIO_API_KEY?.trim();
  const base: Probe = { vendor: "Zernio", provider: "zernio", configured: Boolean(key), ok: false, wouldWarn: false };
  if (!key) return { ...base, detail: "ZERNIO_API_KEY is not set" };
  const result = await fetchZernioBalance();
  const parsed = parseZernioBalance(result.body);
  const probe: Probe = {
    ...base,
    ok: result.status >= 200 && result.status < 300,
    httpStatus: result.status,
    remaining: parsed.value,
    unit: parsed.unit ?? null,
    metricType: parsed.metricType,
    detail: parsed.applicable
      ? undefined
      : String(parsed.details.balanceUnavailableReason ?? `HTTP ${result.status} ${result.url}`)
  };
  if (!parsed.applicable || parsed.value === null || result.status >= 400) return { ...probe, ok: result.status < 400 };
  return fromDecision(
    { ...probe, ok: true },
    evaluateLowBalance({
      provider: "zernio",
      metricType: "BALANCE",
      value: parsed.value,
      unit: parsed.unit,
      healthy: true
    })
  );
}

async function main(): Promise<void> {
  const send = process.argv.includes("--send");
  const probes = await Promise.all([
    probeHeygen().catch(fail("HeyGen", "heygen")),
    probeFal().catch(fail("fal.ai", "fal")),
    probeRunway().catch(fail("Runway", "runway")),
    probeElevenLabs().catch(fail("ElevenLabs", "elevenlabs")),
    probeZernio().catch(fail("Zernio", "zernio"))
  ]);
  if (send) {
    const { sendProductionFailureEmail, failureAlertEmail } = await import("@studio/auth");
    for (const probe of probes) {
      if (!probe.wouldWarn || !probe.subject || !probe.text) continue;
      await sendProductionFailureEmail({ subject: probe.subject, text: probe.text });
      probe.detail = `sent to ${failureAlertEmail()}`;
    }
  }
  const report = {
    mode: send ? "send" : "dry-run",
    checkedAt: new Date().toISOString(),
    probes,
    notMetered: UNMETERED_VENDORS
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

function fail(vendor: string, provider: string) {
  return (error: unknown): Probe => ({
    vendor,
    provider,
    configured: true,
    ok: false,
    wouldWarn: false,
    detail: error instanceof Error ? error.message.slice(0, 180) : "request failed"
  });
}

const invoked = process.argv[1] ? import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/")) || process.argv[1].includes("checkBalances") : false;
if (invoked) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "balance check failed";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
