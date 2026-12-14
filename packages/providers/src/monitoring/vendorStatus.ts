import {
  LOW_VIDEO_WARNING,
  NARRATION_CHARS_PER_STANDARD_VIDEO,
  STANDARD_VIDEO_SECONDS,
  meterVideos,
  quoteShareUsd,
  quoteStandardVideo,
  usdPerSecondForProvider,
  type StandardVideoQuote,
  type StandardVideoQuoteInput
} from "@studio/shared";
import {
  balanceThresholdLine,
  evaluateLowBalance,
  serverBalanceThresholds,
  type BalanceThresholdLine,
  type LowBalanceReading
} from "./lowBalance.js";

export type VendorStatusTone = "ok" | "low" | "blocked" | "check_failed" | "no_balance" | "not_configured";

/** Phone and email share this. Unknown means there is no live balance to compare. */
export type VendorAlertLevel = "ok" | "low" | "critical" | "unknown";

export type VendorBalanceSource = "live" | "ledger" | "none";

export interface VendorReading {
  provider: string;
  configured: boolean;
  healthy: boolean | null;
  metricType: string | null;
  value: number | null;
  unit: string | null;
  lastCheckedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  billingFailure: boolean;
  billingUrl?: string | null;
  characterLimit?: number | null;
  characterCount?: number | null;
  runwayCredits?: number | null;
  grokDailyGenerations?: number | null;
  grokMaxDailyGenerations?: number | null;
  heygenBillingType?: string | null;
}

export interface VendorStatusInput {
  /** When omitted, the quote is built from the active render profile. */
  quote?: StandardVideoQuote;
  quoteInput?: StandardVideoQuoteInput;
  readings?: VendorReading[];
  monthSpendUsd?: Record<string, number>;
  /** App cross-post cap from ZERNIO_DAILY_CAP. Not a Zernio wallet. */
  zernioDailyCap?: number | null;
  now?: Date;
  env?: NodeJS.ProcessEnv;
}

export interface VendorStatusRow {
  provider: string;
  name: string;
  status: VendorStatusTone;
  balanceSource: VendorBalanceSource;
  balance: number | null;
  balanceUnit: string | null;
  noBalanceApi: boolean;
  operationsLeft: number | null;
  operationsUnit: string | null;
  videosLeft: number | null;
  /** USD this vendor spends on one active 30s video. Null when it is not on that path. */
  pipelineUsd: number | null;
  /** USD for 30s of this vendor's own video, when it is not the active renderer. */
  vendorVideoUsd: number | null;
  monthSpendUsd: number | null;
  /** False when this app does not write that vendor into the cost ledger. A zero is then "not tracked", not a spend of zero. */
  ledgerTracked: boolean;
  knownLimit: string | null;
  lastCheckedAt: string | null;
  billingUrl: string | null;
  requiredForVideo: boolean;
  note: string | null;
  checkError: string | null;
  /** ok / low / critical / unknown. Critical is an empty wallet or a billing refusal. */
  alertLevel: VendorAlertLevel;
  /** Server warning line for this row's unit. Null when this vendor has no balance API. */
  warningThreshold: number | null;
  /** Empty-wallet line. Null when warningThreshold is null. */
  criticalThreshold: number | null;
  thresholdUnit: "usd" | "credits" | "characters" | null;
  /** Phone shows a tile only for a numeric prepaid balance, or for Google when a probe exists. */
  monitorTile: boolean;
  /** Full-scale value for the tile gauge. The warning line sits at warningThreshold / gaugeMax. */
  gaugeMax: number | null;
}

export interface VendorStatusReport {
  generatedAt: string;
  quote: StandardVideoQuote;
  summary: {
    videosRemaining: number | null;
    bottleneckProvider: string | null;
    bottleneckName: string | null;
    headline: string;
    caveat: string | null;
    unknownBalanceProviders: string[];
  };
  vendors: VendorStatusRow[];
  /** Warning lines from BALANCE_WARN_*. The phone uses these instead of its own defaults. */
  thresholds: BalanceThresholdLine[];
}

const NAMES: Record<string, string> = {
  heygen: "HeyGen",
  fal: "fal.ai",
  runway: "Runway",
  elevenlabs: "ElevenLabs",
  zernio: "Zernio",
  gemini: "Gemini",
  gcs: "Google Cloud Storage",
  shotstack: "Shotstack",
  creem: "Creem",
  hetzner: "Hetzner",
  openai: "OpenAI",
  anthropic: "Anthropic",
  xai: "xAI"
};

/** Pages where a person can add funds. Hetzner has no balance call; the invoice page is the credit screen. */
const BILLING: Record<string, string> = {
  heygen: "https://app.heygen.com/settings/billing",
  fal: "https://fal.ai/dashboard/billing",
  runway: "https://dev.runwayml.com/",
  elevenlabs: "https://elevenlabs.io/app/subscription",
  zernio: "https://zernio.com/dashboard",
  gemini: "https://aistudio.google.com/billing",
  gcs: "https://console.cloud.google.com/billing",
  openai: "https://platform.openai.com/settings/organization/billing/overview",
  anthropic: "https://console.anthropic.com/settings/billing",
  xai: "https://console.x.ai/team/default/billing",
  shotstack: "https://dashboard.shotstack.io/billing",
  creem: "https://www.creem.io/dashboard",
  hetzner: "https://accounts.hetzner.com/invoice"
};

/** These five are the worker's live balance probes. Everyone else is ledger or a dashboard. */
const LIVE_BALANCE = new Set(["heygen", "fal", "runway", "elevenlabs", "zernio"]);

const ALWAYS = [
  "heygen",
  "fal",
  "runway",
  "elevenlabs",
  "zernio",
  "gemini",
  "gcs",
  "shotstack",
  "creem",
  "hetzner"
] as const;

const WHEN_CONFIGURED = ["openai", "anthropic", "xai"] as const;

const LEDGER_TRACKED = new Set([
  "heygen",
  "fal",
  "runway",
  "elevenlabs",
  "gemini",
  "gcs",
  "openai",
  "anthropic",
  "xai"
]);

const NO_BALANCE_NOTE: Record<string, string> = {
  gemini:
    "Google does not return a Gemini prepaid balance for an API key. AI Studio billing is the only balance.",
  gcs: "Cloud Storage has no wallet. Google bills the bucket by usage.",
  shotstack:
    "Shotstack has no billing API. A 402 on generate includes credits, and that call would spend a render, so it is not used here.",
  creem:
    "Creem has no store-balance or payouts API. Payouts run on the 1st and 15th once the dashboard balance is at least $50. Gen AI customer credits are a per-customer wallet, not a merchant balance.",
  hetzner:
    "Hetzner Cloud has no balance, usage, or invoice API. GET /v1/pricing is a price list. Billing is a monthly invoice; prepaid credit is only on the account page.",
  openai:
    "A standard OpenAI API key cannot read billing. The organization costs API needs a separate admin key.",
  anthropic: "Anthropic has no public balance endpoint for a standard API key.",
  xai: "xAI's model list does not return a billing balance."
};

/**
 * One row per paid vendor that can stop a video or a post.
 * Live balances come only from a reading. Ledger spend is never copied into the balance field.
 */
export function buildVendorStatus(input: VendorStatusInput = {}): VendorStatusReport {
  const quote = input.quote ?? quoteStandardVideo(input.quoteInput);
  const readings = new Map((input.readings ?? []).map((reading) => [reading.provider, reading]));
  const spend = input.monthSpendUsd ?? {};
  const now = input.now ?? new Date();
  const env = input.env ?? process.env;
  const required = new Set<string>(["gemini", "gcs", quote.videoProvider]);

  const ids = [...ALWAYS, ...WHEN_CONFIGURED.filter((id) => readings.get(id)?.configured)];
  const vendors = ids.map((id) =>
    rowFor(id, {
      quote,
      reading: id === "hetzner" ? hetznerReading() : readings.get(id),
      required: required.has(id),
      monthSpendUsd: spend[id] ?? 0,
      zernioDailyCap: input.zernioDailyCap ?? null,
      now,
      env
    })
  );

  return {
    generatedAt: now.toISOString(),
    quote,
    summary: summarize(vendors),
    vendors,
    thresholds: serverBalanceThresholds(env)
  };
}

/** Midnight on the first of the month in `timeZone`, as a UTC instant. */
export function zonedMonthStart(now: Date, timeZone: string): Date {
  let zone = timeZone;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now);
  } catch {
    zone = "UTC";
  }
  const ym = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit"
  }).format(now);
  const utcGuess = new Date(`${ym}-01T00:00:00.000Z`);
  return new Date(utcGuess.getTime() - zoneOffsetMs(utcGuess, zone));
}

function hetznerReading(): VendorReading {
  return {
    provider: "hetzner",
    configured: true,
    healthy: true,
    metricType: "SERVICE_HEALTH",
    value: null,
    unit: null,
    lastCheckedAt: null,
    errorCode: null,
    errorMessage: null,
    billingFailure: false
  };
}

function rowFor(
  provider: string,
  ctx: {
    quote: StandardVideoQuote;
    reading: VendorReading | undefined;
    required: boolean;
    monthSpendUsd: number;
    zernioDailyCap: number | null;
    now: Date;
    env: NodeJS.ProcessEnv;
  }
): VendorStatusRow {
  const reading = ctx.reading;
  const pipelineUsd = roundMoney(quoteShareUsd(ctx.quote, provider));
  const vendorVideo = vendorOnlyVideoUsd(provider, ctx.quote);
  const base: VendorStatusRow = {
    provider,
    name: NAMES[provider] ?? provider,
    status: "not_configured",
    balanceSource: "none",
    balance: null,
    balanceUnit: null,
    noBalanceApi: !LIVE_BALANCE.has(provider),
    operationsLeft: null,
    operationsUnit: null,
    videosLeft: null,
    pipelineUsd: pipelineUsd > 0 ? pipelineUsd : null,
    vendorVideoUsd: vendorVideo,
    monthSpendUsd: LEDGER_TRACKED.has(provider) ? roundMoney(ctx.monthSpendUsd) : null,
    ledgerTracked: LEDGER_TRACKED.has(provider),
    knownLimit: knownLimit(provider, reading, ctx.zernioDailyCap),
    lastCheckedAt: reading?.lastCheckedAt ?? null,
    billingUrl: reading?.billingUrl?.trim() || BILLING[provider] || null,
    requiredForVideo: ctx.required,
    note: NO_BALANCE_NOTE[provider] ?? null,
    checkError: null,
    alertLevel: "unknown",
    warningThreshold: null,
    criticalThreshold: null,
    thresholdUnit: null,
    monitorTile: false,
    gaugeMax: null
  };
  const seal = (row: VendorStatusRow) => withAlert(row, reading, ctx.env);

  if (!reading?.configured) {
    return seal({
      ...base,
      status: ctx.required ? "blocked" : "not_configured",
      note: ctx.required ? "Not configured, so a new video cannot use this vendor." : "Not configured."
    });
  }

  if (reading.billingFailure) {
    return seal({ ...base, status: "blocked", note: "A recent request was refused for lack of credit." });
  }

  if (reading.healthy === null && !reading.lastCheckedAt) {
    return seal({ ...base, status: "check_failed", note: "No check has been stored yet." });
  }

  if (reading.healthy === false) {
    return seal({
      ...base,
      status: "check_failed",
      checkError: cleanError(reading.errorMessage),
      note: "The last check failed, so no balance is shown."
    });
  }

  const metered = reading.metricType === "BALANCE" || reading.metricType === "QUOTA";
  const value =
    metered && typeof reading.value === "number" && Number.isFinite(reading.value) ? reading.value : null;
  if (value === null) {
    const expectedLiveNumber = LIVE_BALANCE.has(provider) && provider !== "zernio";
    return seal({
      ...base,
      status: expectedLiveNumber ? "check_failed" : "no_balance",
      balanceSource: base.noBalanceApi ? "ledger" : "none",
      noBalanceApi: true,
      note: expectedLiveNumber
        ? "The vendor answered without a balance figure."
        : (base.note ?? "No balance API."),
      checkError: expectedLiveNumber ? cleanError(reading.errorMessage) : null
    });
  }

  const unit = reading.unit?.trim() || null;
  const usd = isUsd(unit);
  const characters = isCharacters(unit);
  let videosLeft: number | null = null;
  let operationsLeft: number | null = null;
  let operationsUnit: string | null = null;
  let note = base.note;

  if (usd && ctx.required && pipelineUsd > 0) {
    videosLeft = Math.floor(value / pipelineUsd);
    const seconds = ctx.quote.billedVideoSeconds;
    if (seconds > 0) {
      const perSecond = Math.round((pipelineUsd / seconds) * 10000) / 10000;
      operationsLeft = perSecond > 0 ? Math.floor(value / perSecond) : null;
      operationsUnit = "video_seconds";
    }
    note = `${ctx.quote.profileLabel} uses $${pipelineUsd.toFixed(2)} of ${base.name} on one ${ctx.quote.videoSeconds}s video (${ctx.quote.billedVideoSeconds}s billed).`;
  } else if (usd && vendorVideo && vendorVideo > 0) {
    videosLeft = Math.floor(value / vendorVideo);
    const rate = usdPerSecondForProvider(provider).usdPerSecond;
    if (rate && rate > 0) {
      operationsLeft = Math.floor(value / rate);
      operationsUnit = "video_seconds";
    }
    note = `Not the active renderer. $${vendorVideo.toFixed(2)} is 30s at this vendor's own rate.`;
  } else if (characters) {
    operationsLeft = Math.max(0, Math.floor(value / NARRATION_CHARS_PER_STANDARD_VIDEO));
    operationsUnit = "narrations";
    videosLeft = null;
    note = `A ${STANDARD_VIDEO_SECONDS}s narration is about ${NARRATION_CHARS_PER_STANDARD_VIDEO} characters. The active video uses Gemini for speech unless a voice clone is on.`;
  } else if (isCredits(unit)) {
    operationsLeft = Math.floor(value);
    operationsUnit = "credits";
    note = "This balance is in credits, not dollars, so it is not converted into videos.";
  }

  if (provider === "runway" && ctx.required && videosLeft !== null) {
    const daily = dailyClipsLeft(reading);
    if (daily !== null && ctx.quote.sceneCount > 0) {
      const byCap = Math.floor(daily / ctx.quote.sceneCount);
      videosLeft = Math.min(videosLeft, byCap);
    }
  }

  const low = isLow(provider, value, unit, reading, videosLeft, operationsLeft, ctx);
  let status: VendorStatusTone = "ok";
  if (ctx.required && (videosLeft === 0 || (isCredits(unit) && value <= 0))) status = "blocked";
  else if (
    low ||
    (operationsUnit === "narrations" && operationsLeft !== null && operationsLeft <= LOW_VIDEO_WARNING)
  ) {
    status = "low";
  }

  return seal({
    ...base,
    status,
    balanceSource: "live",
    balance: value,
    balanceUnit: unit,
    noBalanceApi: false,
    operationsLeft,
    operationsUnit,
    videosLeft,
    note
  });
}

function withAlert(
  row: VendorStatusRow,
  reading: VendorReading | undefined,
  env: NodeJS.ProcessEnv
): VendorStatusRow {
  const line = balanceThresholdLine(row.provider, row.balanceUnit ?? reading?.unit, env);
  const liveNumber =
    LIVE_BALANCE.has(row.provider) && row.balance !== null && Number.isFinite(row.balance);
  const scale =
    liveNumber && line && line.warning > 0 ? Math.max(line.warning * 3, row.balance!) : row.balance;
  return {
    ...row,
    alertLevel: alertLevelFor(row, reading, line),
    warningThreshold: line?.warning ?? null,
    criticalThreshold: line ? line.critical : null,
    thresholdUnit: line?.unit ?? null,
    monitorTile: liveNumber,
    gaugeMax: liveNumber && scale !== null ? scale : null
  };
}

/**
 * Phone alerts follow the published BALANCE_WARN line, not the production-capacity status.
 * A few videos left can still sit above that line. Critical is an empty wallet or a refused charge.
 */
function alertLevelFor(
  row: VendorStatusRow,
  reading: VendorReading | undefined,
  line: { warning: number; critical: number } | null
): VendorAlertLevel {
  if (reading?.configured !== true) return "unknown";
  if (reading.billingFailure) return "critical";
  if (row.balance === null || !Number.isFinite(row.balance)) return "unknown";
  if (row.balance <= (line?.critical ?? 0)) return "critical";
  if (!line) return "unknown";
  if (row.balance <= line.warning) return "low";
  return "ok";
}

function isLow(
  provider: string,
  value: number,
  unit: string | null,
  reading: VendorReading,
  videosLeft: number | null,
  operationsLeft: number | null,
  ctx: { now: Date; env: NodeJS.ProcessEnv; required: boolean }
): boolean {
  if (videosLeft !== null && videosLeft <= LOW_VIDEO_WARNING) return true;
  if (provider === "elevenlabs" && operationsLeft !== null && operationsLeft <= LOW_VIDEO_WARNING)
    return true;
  const metric = reading.metricType === "QUOTA" ? "QUOTA" : "BALANCE";
  const probe: LowBalanceReading = {
    provider,
    value,
    unit,
    metricType: metric,
    healthy: true
  };
  return evaluateLowBalance(probe, ctx.env, ctx.now) !== null;
}

function vendorOnlyVideoUsd(provider: string, quote: StandardVideoQuote): number | null {
  if (provider === quote.videoProvider) return null;
  if (provider !== "heygen" && provider !== "fal" && provider !== "runway" && provider !== "gemini")
    return null;
  const rate = usdPerSecondForProvider(provider).usdPerSecond;
  if (!rate || rate <= 0) return null;
  const metered = meterVideos({ balance: rate * STANDARD_VIDEO_SECONDS, unit: "USD", usdPerSecond: rate });
  return metered.costPerVideoUsd;
}

function dailyClipsLeft(reading: VendorReading): number | null {
  const max = reading.grokMaxDailyGenerations;
  const used = reading.grokDailyGenerations;
  if (typeof max !== "number" || typeof used !== "number") return null;
  return Math.max(0, max - used);
}

function knownLimit(
  provider: string,
  reading: VendorReading | undefined,
  zernioDailyCap: number | null
): string | null {
  if (provider === "elevenlabs" && reading && typeof reading.characterLimit === "number") {
    const used = typeof reading.characterCount === "number" ? reading.characterCount : null;
    return used === null
      ? `Character allowance ${reading.characterLimit}.`
      : `Characters used ${used} of ${reading.characterLimit}.`;
  }
  if (provider === "runway" && reading && typeof reading.grokMaxDailyGenerations === "number") {
    const used = typeof reading.grokDailyGenerations === "number" ? reading.grokDailyGenerations : 0;
    const credits =
      typeof reading.runwayCredits === "number" ? ` ${reading.runwayCredits} credits at $0.01 each.` : "";
    return `Grok Imagine daily cap ${used} of ${reading.grokMaxDailyGenerations} generations.${credits}`;
  }
  if (provider === "heygen" && reading?.heygenBillingType) {
    return `HeyGen billing type: ${reading.heygenBillingType}.`;
  }
  if (provider === "zernio" && zernioDailyCap !== null) {
    return `Growth cross-posts are capped at ${zernioDailyCap} per day. That is an app limit, not a Zernio balance.`;
  }
  if (provider === "creem") {
    return "Payout minimum $50, paid on the 1st and 15th from the Creem balance page.";
  }
  if (provider === "hetzner") {
    return "Monthly invoice. No prepaid balance is readable from this app.";
  }
  if (provider === "runway" && typeof reading?.runwayCredits === "number") {
    return `${reading.runwayCredits} Runway credits at $0.01 each.`;
  }
  return null;
}

function summarize(vendors: VendorStatusRow[]): VendorStatusReport["summary"] {
  const blocking = vendors.filter(
    (vendor) => vendor.requiredForVideo && (vendor.status === "blocked" || vendor.status === "check_failed")
  );
  const priced = vendors.filter((vendor) => vendor.requiredForVideo && vendor.videosLeft !== null);
  const unknown = vendors.filter(
    (vendor) =>
      vendor.requiredForVideo &&
      vendor.noBalanceApi &&
      vendor.videosLeft === null &&
      vendor.status !== "blocked" &&
      vendor.status !== "check_failed"
  );

  let videosRemaining: number | null = null;
  let bottleneck: VendorStatusRow | null = null;
  if (blocking.length) {
    videosRemaining = 0;
    bottleneck = blocking[0] ?? null;
  } else if (priced.length) {
    bottleneck = priced.reduce((tightest, vendor) =>
      (vendor.videosLeft ?? 0) < (tightest.videosLeft ?? 0) ? vendor : tightest
    );
    videosRemaining = bottleneck.videosLeft;
  }

  const name = bottleneck?.name ?? null;
  const headline =
    videosRemaining === null
      ? "Production's remaining videos are unknown; no priced vendor balance covers the active video."
      : `Production can make about ${videosRemaining} more ${videosRemaining === 1 ? "video" : "videos"}; the bottleneck is ${name ?? "unknown"}.`;
  const caveat = unknown.length
    ? `No balance API: ${unknown.map((vendor) => vendor.name).join(", ")}. This count does not include them.`
    : null;

  return {
    videosRemaining,
    bottleneckProvider: bottleneck?.provider ?? null,
    bottleneckName: name,
    headline,
    caveat,
    unknownBalanceProviders: unknown.map((vendor) => vendor.provider)
  };
}

function isUsd(unit: string | null): boolean {
  return (unit ?? "").trim().toLowerCase().startsWith("usd");
}

function isCharacters(unit: string | null): boolean {
  return (unit ?? "").toLowerCase().includes("character");
}

function isCredits(unit: string | null): boolean {
  const unitName = (unit ?? "").toLowerCase();
  return unitName.includes("credit") && !isUsd(unit);
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function cleanError(message: string | null | undefined): string | null {
  if (!message) return null;
  if (/bearer|api[_-]?key|token|secret/i.test(message)) return "Check failed.";
  return message.slice(0, 180);
}

function zoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).formatToParts(date);
  const bag = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(
    Number(bag.year),
    Number(bag.month) - 1,
    Number(bag.day),
    Number(bag.hour),
    Number(bag.minute),
    Number(bag.second)
  );
  return asUtc - date.getTime();
}
