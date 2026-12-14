import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import type { VendorAlertLevel, VendorStatusRow } from "./vendorStatus.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REMOTE_TTL_MS = 5 * 60 * 1000;

export interface GoogleSignals {
  creditsRemaining: number | null;
  creditsOriginal: number | null;
  spendUsd: number | null;
  budgetUsd: number | null;
  quotaRemaining: number | null;
  quotaLimit: number | null;
  billingFailure: boolean;
  quotaBlocked: boolean;
  /** Remaining dollars that count as low. */
  warnUsd: number;
}

/**
 * One Google tile. Credits win, then budget minus spend, then quota headroom.
 * AI Studio Prepay has no balance API, so a declared budget minus measured spend is the stand-in.
 */
export function decideGoogleTile(input: GoogleSignals, now = new Date()): VendorStatusRow | null {
  const blocked = input.billingFailure || input.quotaBlocked;
  const money = moneyGauge(input);
  const quota =
    input.quotaRemaining !== null && input.quotaLimit !== null && input.quotaLimit > 0
      ? { remaining: Math.max(0, input.quotaRemaining), limit: input.quotaLimit }
      : null;

  if (!money && !quota && !blocked) return null;

  const balance = money ? money.remaining : quota ? quota.remaining : 0;
  const gaugeMax = money ? money.capacity : quota ? quota.limit : 1;
  const warning = money ? input.warnUsd : quota ? quota.limit * 0.2 : null;
  let alertLevel: VendorAlertLevel = "ok";
  if (blocked || balance <= 0) alertLevel = "critical";
  else if (warning !== null && balance <= warning) alertLevel = "low";

  return {
    provider: "google",
    name: "Google",
    status: alertLevel === "critical" ? "blocked" : alertLevel === "low" ? "low" : "ok",
    balanceSource: money?.source === "ledger" ? "ledger" : "live",
    balance,
    balanceUnit: money ? "USD" : "quota",
    noBalanceApi: false,
    operationsLeft: null,
    operationsUnit: null,
    videosLeft: null,
    pipelineUsd: null,
    vendorVideoUsd: null,
    monthSpendUsd: input.spendUsd,
    ledgerTracked: input.spendUsd !== null,
    knownLimit: money?.source ?? (quota ? "quota" : blocked ? "blocked" : null),
    lastCheckedAt: now.toISOString(),
    billingUrl: "https://console.cloud.google.com/billing",
    requiredForVideo: true,
    note: null,
    checkError: null,
    alertLevel,
    warningThreshold: warning,
    criticalThreshold: 0,
    thresholdUnit: money ? "usd" : null,
    monitorTile: true,
    gaugeMax
  };
}

function moneyGauge(input: GoogleSignals): { remaining: number; capacity: number; source: string } | null {
  if (input.creditsRemaining !== null) {
    const remaining = Math.max(0, input.creditsRemaining);
    const capacity =
      input.creditsOriginal !== null && input.creditsOriginal > 0
        ? Math.max(input.creditsOriginal, remaining)
        : Math.max(remaining, input.warnUsd * 3, 1);
    return { remaining, capacity, source: "credits" };
  }
  if (input.budgetUsd !== null && input.budgetUsd > 0 && input.spendUsd !== null) {
    const remaining = Math.max(0, input.budgetUsd - input.spendUsd);
    return { remaining, capacity: input.budgetUsd, source: "budget" };
  }
  return null;
}

export function moneyAmount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  if (!value || typeof value !== "object") return null;
  const record = value as { units?: unknown; nanos?: unknown };
  const units = typeof record.units === "string" || typeof record.units === "number" ? Number(record.units) : 0;
  const nanos = typeof record.nanos === "number" ? record.nanos : 0;
  if (!Number.isFinite(units) || !Number.isFinite(nanos)) return null;
  if (record.units === undefined && record.nanos === undefined) return null;
  return units + nanos / 1_000_000_000;
}

export function parseCredits(body: unknown): { remaining: number; original: number } | null {
  const credits = arrayField(body, "credits");
  if (!credits) return null;
  let remaining = 0;
  let original = 0;
  let found = false;
  for (const credit of credits) {
    if (!credit || typeof credit !== "object") continue;
    const row = credit as Record<string, unknown>;
    const left = moneyAmount(row.remainingAmount ?? row.remaining_amount);
    const start = moneyAmount(row.originalAmount ?? row.original_amount ?? row.amount);
    if (left === null && start === null) continue;
    found = true;
    remaining += left ?? 0;
    original += start ?? left ?? 0;
  }
  return found ? { remaining, original } : null;
}

export function parseBudgetUsd(body: unknown, preferredName?: string): number | null {
  const budgets = arrayField(body, "budgets");
  if (!budgets) return null;
  const named = preferredName?.trim().toLowerCase();
  const rows = budgets.filter((row) => row && typeof row === "object") as Record<string, unknown>[];
  const picked =
    (named ? rows.find((row) => String(row.displayName ?? "").toLowerCase() === named) : undefined) ?? rows[0];
  if (!picked) return null;
  const amount = picked.amount;
  if (!amount || typeof amount !== "object") return null;
  const specified = (amount as { specifiedAmount?: unknown }).specifiedAmount;
  return moneyAmount(specified);
}

export function parseBigQueryNetCost(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const rows = (body as { rows?: unknown }).rows;
  if (!Array.isArray(rows) || !rows[0] || typeof rows[0] !== "object") return null;
  const cell = (rows[0] as { f?: Array<{ v?: unknown }> }).f?.[0]?.v;
  if (cell === null || cell === undefined || cell === "") return 0;
  const value = Number(cell);
  return Number.isFinite(value) ? value : null;
}

export function parseQuotaHeadroom(usageBody: unknown, limitBody: unknown): { remaining: number; limit: number } | null {
  const limits = seriesByMetric(limitBody);
  let tightest: { remaining: number; limit: number } | null = null;
  for (const series of seriesList(usageBody)) {
    const metric = series.metric;
    const usage = series.value;
    const limit = metric ? limits.get(metric) : undefined;
    if (usage === null || limit === undefined || !(limit > 0)) continue;
    const remaining = Math.max(0, limit - usage);
    if (!tightest || remaining / limit < tightest.remaining / tightest.limit) {
      tightest = { remaining, limit };
    }
  }
  return tightest;
}

export function quotaExceeded(body: unknown): boolean {
  for (const series of seriesList(body)) {
    if (series.value !== null && series.value > 0) return true;
  }
  return false;
}

export interface GoogleUsageInput {
  env?: NodeJS.ProcessEnv;
  ledgerSpendUsd: number;
  billingFailure: boolean;
  quotaBlocked: boolean;
  now?: Date;
  fresh?: boolean;
  fetchImpl?: typeof fetch;
  getAccessToken?: () => Promise<string | null>;
}

let remoteCache: { at: number; key: string; value: RemoteReading } | null = null;

interface RemoteReading {
  creditsRemaining: number | null;
  creditsOriginal: number | null;
  bigQuerySpend: number | null;
  budgetFromApi: number | null;
  quotaRemaining: number | null;
  quotaLimit: number | null;
  quotaExceeded: boolean;
}

export async function readGoogleUsage(input: GoogleUsageInput): Promise<VendorStatusRow | null> {
  const env = input.env ?? process.env;
  const warnUsd = positiveNumber(env.GOOGLE_CREDIT_WARN_USD) ?? positiveNumber(env.GOOGLE_BUDGET_WARN_USD) ?? 10;
  const remote = await loadRemote(env, input).catch(() => emptyRemote());
  const budget = positiveNumber(env.GOOGLE_BUDGET_USD) ?? remote.budgetFromApi;
  const spend = remote.bigQuerySpend !== null ? remote.bigQuerySpend : budget !== null ? input.ledgerSpendUsd : null;
  return decideGoogleTile(
    {
      creditsRemaining: remote.creditsRemaining,
      creditsOriginal: remote.creditsOriginal,
      spendUsd: spend,
      budgetUsd: budget,
      quotaRemaining: remote.quotaRemaining,
      quotaLimit: remote.quotaLimit,
      billingFailure: input.billingFailure,
      quotaBlocked: input.quotaBlocked || remote.quotaExceeded,
      warnUsd
    },
    input.now
  );
}

async function loadRemote(env: NodeJS.ProcessEnv, input: GoogleUsageInput): Promise<RemoteReading> {
  const billingId = billingAccountId(env.GOOGLE_BILLING_ACCOUNT_ID);
  const project = env.GOOGLE_CLOUD_PROJECT?.trim() || "";
  const table = env.GOOGLE_BILLING_EXPORT_TABLE?.trim() || "";
  const key = [billingId, project, table, env.GOOGLE_BILLING_BUDGET_NAME ?? ""].join("|");
  if (!billingId && !project && !table) return emptyRemote();
  const now = Date.now();
  if (!input.fresh && remoteCache && remoteCache.key === key && now - remoteCache.at < REMOTE_TTL_MS) {
    return remoteCache.value;
  }
  const token = input.getAccessToken ? await input.getAccessToken() : await mintAccessToken(env, input.fetchImpl);
  if (!token) return emptyRemote();
  const fetchImpl = input.fetchImpl ?? fetch;
  const value = emptyRemote();
  if (billingId) {
    const credits = await getJson(
      fetchImpl,
      token,
      `https://cloudbilling.googleapis.com/v1/billingAccounts/${billingId}/credits`
    );
    const parsed = parseCredits(credits);
    if (parsed) {
      value.creditsRemaining = parsed.remaining;
      value.creditsOriginal = parsed.original;
    }
    const budgets = await getJson(
      fetchImpl,
      token,
      `https://billingbudgets.googleapis.com/v1/billingAccounts/${billingId}/budgets`
    );
    value.budgetFromApi = parseBudgetUsd(budgets, env.GOOGLE_BILLING_BUDGET_NAME);
  }
  if (table && project && isSafeTable(table)) {
    value.bigQuerySpend = await queryMonthSpend(fetchImpl, token, project, table, input.now ?? new Date());
  }
  if (project) {
    const end = (input.now ?? new Date()).toISOString();
    const start = new Date((input.now ?? new Date()).getTime() - 60 * 60 * 1000).toISOString();
    const usage = await getJson(fetchImpl, token, quotaSeriesUrl(project, "serviceruntime.googleapis.com/quota/allocation/usage", start, end));
    const limit = await getJson(fetchImpl, token, quotaSeriesUrl(project, "serviceruntime.googleapis.com/quota/limit", start, end));
    const headroom = parseQuotaHeadroom(usage, limit);
    if (headroom) {
      value.quotaRemaining = headroom.remaining;
      value.quotaLimit = headroom.limit;
    }
    const exceeded = await getJson(
      fetchImpl,
      token,
      quotaSeriesUrl(project, "serviceruntime.googleapis.com/quota/exceeded", start, end)
    );
    value.quotaExceeded = quotaExceeded(exceeded);
  }
  remoteCache = { at: now, key, value };
  return value;
}

function emptyRemote(): RemoteReading {
  return {
    creditsRemaining: null,
    creditsOriginal: null,
    bigQuerySpend: null,
    budgetFromApi: null,
    quotaRemaining: null,
    quotaLimit: null,
    quotaExceeded: false
  };
}

function billingAccountId(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  return trimmed.replace(/^billingAccounts\//, "");
}

function positiveNumber(raw: string | undefined): number | null {
  if (!raw?.trim()) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function isSafeTable(table: string): boolean {
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/.test(table);
}

function quotaSeriesUrl(project: string, metric: string, start: string, end: string): string {
  const filter = `metric.type="${metric}" AND resource.labels.service="generativelanguage.googleapis.com"`;
  const params = new URLSearchParams({
    filter,
    "interval.startTime": start,
    "interval.endTime": end,
    "aggregation.alignmentPeriod": "3600s",
    "aggregation.perSeriesAligner": "ALIGN_MAX",
    pageSize: "20"
  });
  return `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(project)}/timeSeries?${params}`;
}

async function queryMonthSpend(
  fetchImpl: typeof fetch,
  token: string,
  project: string,
  table: string,
  now: Date
): Promise<number | null> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const query = `SELECT SUM(cost) + SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)) AS net_cost
FROM \`${table}\`
WHERE usage_start_time >= @start AND project.id = @project`;
  const response = await fetchImpl(`https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(project)}/queries`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      query,
      useLegacySql: false,
      timeoutMs: 8000,
      parameterMode: "NAMED",
      queryParameters: [
        { name: "start", parameterType: { type: "TIMESTAMP" }, parameterValue: { value: monthStart.toISOString() } },
        { name: "project", parameterType: { type: "STRING" }, parameterValue: { value: project } }
      ]
    })
  });
  if (!response.ok) return null;
  return parseBigQueryNetCost(await response.json().catch(() => null));
}

async function getJson(fetchImpl: typeof fetch, token: string, url: string): Promise<unknown> {
  const response = await fetchImpl(url, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

function arrayField(body: unknown, key: string): unknown[] | null {
  if (!body || typeof body !== "object") return null;
  const value = (body as Record<string, unknown>)[key];
  return Array.isArray(value) ? value : null;
}

function seriesList(body: unknown): Array<{ metric: string | null; value: number | null }> {
  const rows = arrayField(body, "timeSeries");
  if (!rows) return [];
  return rows.map((row) => {
    if (!row || typeof row !== "object") return { metric: null, value: null };
    const series = row as {
      metric?: { labels?: Record<string, string> };
      points?: Array<{ value?: Record<string, unknown> }>;
    };
    const metric = series.metric?.labels?.quota_metric ?? null;
    const point = series.points?.[0]?.value;
    return { metric, value: pointValue(point) };
  });
}

function seriesByMetric(body: unknown): Map<string, number> {
  const map = new Map<string, number>();
  for (const series of seriesList(body)) {
    if (series.metric && series.value !== null) map.set(series.metric, series.value);
  }
  return map;
}

function pointValue(value: Record<string, unknown> | undefined): number | null {
  if (!value) return null;
  const raw = value.int64Value ?? value.doubleValue ?? value.distributionValue;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim() && Number.isFinite(Number(raw))) return Number(raw);
  return null;
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

function serviceAccount(env: NodeJS.ProcessEnv): ServiceAccount | null {
  const inline = env.GCS_CREDENTIALS_JSON?.trim();
  if (inline) {
    const parsed = parseServiceAccount(inline);
    if (parsed) return parsed;
  }
  const path = env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (!path) return null;
  try {
    return parseServiceAccount(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function parseServiceAccount(raw: string): ServiceAccount | null {
  try {
    const parsed = JSON.parse(raw) as { client_email?: unknown; private_key?: unknown };
    if (typeof parsed.client_email === "string" && typeof parsed.private_key === "string") {
      return { client_email: parsed.client_email, private_key: parsed.private_key };
    }
  } catch {
    return null;
  }
  return null;
}

let tokenCache: { token: string; exp: number } | null = null;

async function mintAccessToken(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (tokenCache && tokenCache.exp > Date.now() + 60_000) return tokenCache.token;
  const account = serviceAccount(env);
  if (!account) return null;
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600
    })
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  signer.end();
  let signature: string;
  try {
    signature = signer.sign(account.private_key).toString("base64url");
  } catch {
    return null;
  }
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claim}.${signature}`
    })
  });
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as { access_token?: unknown } | null;
  if (!body || typeof body.access_token !== "string") return null;
  tokenCache = { token: body.access_token, exp: Date.now() + 50 * 60 * 1000 };
  return body.access_token;
}

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}
