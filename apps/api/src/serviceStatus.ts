import { prisma } from "@studio/infra-prisma";
import { getPlatformSettings } from "@studio/billing";
import {
  balanceWarningTimeZone,
  buildVendorStatus,
  clearServiceCapacityCache,
  geminiModels,
  getProviderInventory,
  officialBillingUrl,
  pollProviderMonitors,
  readGoogleUsage,
  unrecoveredBillingFailureAt,
  zonedMonthStart,
  type VendorReading,
  type VendorStatusReport
} from "@studio/providers";
import { isBudgetMode, quoteStandardVideo } from "@studio/shared";
import { costEventProvider } from "./servicesOverview.js";

const CORE = [
  "heygen",
  "fal",
  "runway",
  "elevenlabs",
  "zernio",
  "gemini",
  "gcs",
  "shotstack",
  "creem",
  "openai",
  "anthropic",
  "xai"
] as const;

let lastLiveAt = 0;

export interface ServiceStatusPayload extends VendorStatusReport {
  readFrom: "worker_poll" | "live";
  rateLimited: boolean;
  liveError: string | null;
}

/**
 * Admin vendor status. Page loads reuse the worker's poll when it is still fresh.
 * A live recheck is forced by `live`, and skipped when one just ran, so a double-click
 * does not hit every vendor again.
 */
export async function getAdminServiceStatus(options: { live?: boolean } = {}): Promise<ServiceStatusPayload> {
  const now = new Date();
  const settings = await getPlatformSettings();
  const models = geminiModels();
  const quote = quoteStandardVideo({
    renderProfileId: settings.defaultRenderProfile,
    budgetMode: isBudgetMode(null),
    musicModel: models.music,
    now
  });

  let monitors = await loadMonitors();
  const inventory = await getProviderInventory();
  const configured = new Map(inventory.map((entry) => [entry.provider, entry.configured]));
  let readFrom: "worker_poll" | "live" = "worker_poll";
  let rateLimited = false;
  let liveError: string | null = null;

  const stale = requiredProviders(quote.videoProvider).some((provider) => {
    if (!configured.get(provider)) return false;
    const checked = monitors.get(provider)?.lastCheckedAt?.getTime() ?? 0;
    return Date.now() - checked > pollFreshMs();
  });
  const wantLive = options.live === true || stale;
  if (wantLive) {
    if (Date.now() - lastLiveAt < liveTtlMs()) {
      rateLimited = options.live === true;
      readFrom = lastLiveAt > 0 ? "live" : "worker_poll";
    } else {
      try {
        await pollProviderMonitors(undefined, "api");
        clearServiceCapacityCache();
        lastLiveAt = Date.now();
        monitors = await loadMonitors();
        readFrom = "live";
      } catch (error) {
        liveError = safeError(error);
      }
    }
  }

  const monthStart = zonedMonthStart(now, balanceWarningTimeZone());
  const [spend, failures] = await Promise.all([
    monthSpend(monthStart),
    billingFailures([...configured.entries()].filter(([, on]) => on).map(([provider]) => provider))
  ]);

  const readings: VendorReading[] = CORE.filter(
    (provider) => configured.has(provider) || provider === "gemini" || provider === "gcs"
  ).map((provider) =>
    toReading(
      provider,
      configured.get(provider) === true,
      monitors.get(provider),
      failures.get(provider) === true
    )
  );

  const report = buildVendorStatus({
    quote,
    readings,
    monthSpendUsd: spend,
    zernioDailyCap: zernioDailyCap(),
    now
  });

  const google = await readGoogleUsage({
    ledgerSpendUsd: (spend.gemini ?? 0) + (spend.gcs ?? 0),
    billingFailure: failures.get("gemini") === true || failures.get("gcs") === true,
    quotaBlocked: await recentGoogleQuotaBlock(),
    now,
    fresh: options.live === true
  }).catch(() => null);
  if (google) {
    report.vendors = [google, ...report.vendors.filter((vendor) => vendor.provider !== "google")];
  }

  return { ...report, readFrom, rateLimited, liveError };
}

function requiredProviders(videoProvider: string): string[] {
  return [videoProvider, "gemini", "gcs"];
}

/** A Gemini or Storage 429/402 in the last hour, from the worker's own snapshots. */
async function recentGoogleQuotaBlock(): Promise<boolean> {
  const since = new Date(Date.now() - 60 * 60 * 1000);
  const hit = await prisma.providerSnapshot
    .findFirst({
      where: {
        checkedAt: { gte: since },
        monitor: { provider: { in: ["gemini", "gcs"] } },
        OR: [
          { errorCode: { in: ["http_429", "http_402", "billing_failure"] } },
          { errorMessage: { contains: "RESOURCE_EXHAUSTED" } },
          { errorMessage: { contains: "Quota exceeded" } }
        ]
      },
      select: { id: true }
    })
    .catch(() => null);
  return hit !== null;
}

function pollFreshMs(): number {
  return Math.max(60_000, Number(process.env.PROVIDER_MONITOR_INTERVAL_MS ?? 300_000) || 300_000) + 60_000;
}

function liveTtlMs(): number {
  return Math.max(15_000, Number(process.env.SERVICE_CAPACITY_CACHE_MS ?? 60_000) || 60_000);
}

function billingWindowMs(): number {
  return Math.max(60_000, Number(process.env.SERVICE_CAPACITY_BILLING_WINDOW_MS ?? 1_800_000) || 1_800_000);
}

async function loadMonitors() {
  const rows = await prisma.providerMonitor.findMany({
    include: { snapshots: { orderBy: { checkedAt: "desc" }, take: 1 } }
  });
  return new Map(rows.map((row) => [row.provider, row]));
}

async function billingFailures(providers: string[]): Promise<Map<string, boolean>> {
  const windowMs = billingWindowMs();
  const pairs = await Promise.all(
    providers.map(async (provider) => {
      const at = await unrecoveredBillingFailureAt(provider, windowMs).catch(() => null);
      return [provider, at !== null] as const;
    })
  );
  return new Map(pairs);
}

async function monthSpend(since: Date): Promise<Record<string, number>> {
  const events = await prisma.costEvent.findMany({
    where: { startedAt: { gte: since } },
    select: { activityType: true, model: true, metadata: true, costUsd: true },
    take: 100_000
  });
  const totals: Record<string, number> = {};
  for (const event of events) {
    const provider = costEventProvider(event);
    totals[provider] = (totals[provider] ?? 0) + event.costUsd;
  }
  return totals;
}

type MonitorRow = Awaited<ReturnType<typeof loadMonitors>> extends Map<string, infer Row> ? Row : never;

function toReading(
  provider: string,
  configured: boolean,
  monitor: MonitorRow | undefined,
  billingFailure: boolean
): VendorReading {
  const snapshot = monitor?.snapshots[0];
  const details = asRecord(snapshot?.details);
  return {
    provider,
    configured,
    healthy: snapshot ? snapshot.healthy : null,
    metricType: monitor?.metricType ?? null,
    value: typeof monitor?.lastValue === "number" ? monitor.lastValue : null,
    unit: monitor?.unit ?? null,
    lastCheckedAt: monitor?.lastCheckedAt?.toISOString() ?? null,
    errorCode: monitor?.lastErrorCode ?? snapshot?.errorCode ?? null,
    errorMessage: monitor?.lastErrorMessage ?? snapshot?.errorMessage ?? null,
    billingFailure,
    billingUrl: monitor?.billingUrl ?? officialBillingUrl(provider),
    characterLimit: num(details, "characterLimit"),
    characterCount: num(details, "characterCount"),
    runwayCredits: num(details, "creditBalance"),
    grokDailyGenerations: num(details, "grokDailyGenerations"),
    grokMaxDailyGenerations: num(details, "grokMaxDailyGenerations"),
    heygenBillingType: typeof details.billingType === "string" ? details.billingType : null
  };
}

/** Same default as the growth app's zernioDailyCap. Shown only as an app cap. */
function zernioDailyCap(): number | null {
  if (!process.env.ZERNIO_API_KEY?.trim()) return null;
  const parsed = Number(process.env.ZERNIO_DAILY_CAP?.trim());
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 20) return parsed;
  return 3;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function num(details: Record<string, unknown>, key: string): number | null {
  const value = details[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "live check failed";
  if (/bearer|api[_-]?key|token|secret/i.test(message)) return "Live check failed.";
  return message.slice(0, 180);
}
