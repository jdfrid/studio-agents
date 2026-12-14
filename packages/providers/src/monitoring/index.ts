import { createHash } from "node:crypto";
import {
  Prisma,
  prisma,
  type CostActivityType,
  type ProviderAlertSeverity,
  type ProviderMetricType
} from "@studio/infra-prisma";
import { checkGcsBucket } from "../gcs.js";
import {
  capacityAlertCopy,
  capacityStopsProduction,
  meterVideos,
  productionBlockedNotice,
  resolveRenderProfile,
  usdPerSecondForProvider
} from "@studio/shared";
import {
  evaluateLowBalance,
  fetchZernioBalance,
  heygenBalanceUrl,
  isLowBalanceVendor,
  lowBalanceAlertAction,
  lowBalanceEmail,
  warnedDayFromMetadata,
  zernioReadingFromFetch
} from "./lowBalance.js";
export { balanceWarningTimeZone, serverBalanceThresholds } from "./lowBalance.js";
export { buildVendorStatus, zonedMonthStart } from "./vendorStatus.js";
export { readGoogleUsage } from "./googleUsage.js";
export type { BalanceThresholdLine } from "./lowBalance.js";
export type {
  VendorAlertLevel,
  VendorReading,
  VendorStatusReport,
  VendorStatusRow
} from "./vendorStatus.js";

export interface ProviderReading {
  provider: string;
  displayName: string;
  metricType: ProviderMetricType;
  value: number | null;
  unit?: string;
  healthy: boolean;
  source: string;
  sourceRealtime: boolean;
  details?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
  billingUrl?: string;
  sourceEvent?: string;
  operationalStatus?: "HEALTHY" | "DEGRADED" | "NOT_CONFIGURED" | "DISABLED" | "PERMISSION_ERROR";
}

export interface ProviderMonitorAdapter {
  provider: string;
  read(): Promise<ProviderReading>;
}

export interface MonitorThresholds {
  warning: number | null;
  critical: number | null;
}

const OFFICIAL_BILLING_URLS: Record<string, string> = {
  gemini: "https://aistudio.google.com/billing",
  gcs: "https://console.cloud.google.com/billing",
  fal: "https://fal.ai/dashboard/billing",
  heygen: "https://app.heygen.com/settings/billing",
  runway: "https://dev.runwayml.com/",
  elevenlabs: "https://elevenlabs.io/app/subscription",
  zernio: "https://zernio.com/dashboard",
  creem: "https://www.creem.io/dashboard",
  openai: "https://platform.openai.com/settings/organization/billing/overview",
  anthropic: "https://console.anthropic.com/settings/billing",
  xai: "https://console.x.ai/team/default/billing",
  shotstack: "https://dashboard.shotstack.io/billing",
  pexels: "https://www.pexels.com/api/",
  freesound: "https://freesound.org/home/apply/"
};

export function officialBillingUrl(provider: string): string | null {
  return OFFICIAL_BILLING_URLS[provider.toLowerCase()] ?? null;
}

export function calculateRunwayHours(
  remaining: number | null,
  consumed: number,
  elapsedHours: number
): number | null {
  if (remaining === null || remaining < 0 || consumed <= 0 || elapsedHours <= 0) return null;
  const hourlyRate = consumed / elapsedHours;
  return hourlyRate > 0 ? remaining / hourlyRate : null;
}

export function severityForReading(
  reading: Pick<ProviderReading, "healthy" | "value" | "operationalStatus">,
  thresholds: MonitorThresholds
): ProviderAlertSeverity | null {
  if (reading.operationalStatus === "DISABLED") return null;
  if (!reading.healthy) return "CRITICAL";
  if (reading.value === null) return null;
  if (thresholds.critical !== null && reading.value <= thresholds.critical) return "CRITICAL";
  if (thresholds.warning !== null && reading.value <= thresholds.warning) return "WARNING";
  return null;
}

function redact(message: string | undefined): string | undefined {
  if (!message) return undefined;
  return message
    .replace(/(bearer\s+)[^\s]+/gi, "$1[redacted]")
    .replace(/([?&](?:key|token|api_key)=)[^&\s]+/gi, "$1[redacted]")
    .slice(0, 500);
}

function fingerprint(provider: string, code: string): string {
  return createHash("sha256").update(`${provider}:${code}`).digest("hex");
}

const PROVIDER_NAMES_HE: Record<string, string> = {
  gemini: "Google AI — Gemini, Omni ו‑Veo",
  gcs: "Google Cloud Storage",
  fal: "fal.ai — מודלי רינדור",
  heygen: "HeyGen — וידאו וסנכרון שפתיים",
  runway: "Runway — Grok Imagine וידאו",
  elevenlabs: "ElevenLabs — קול וקריינות",
  zernio: "Zernio — פרסום לרשתות",
  creem: "Creem — חיוב לקוחות ובדיקת תוכן",
  openai: "OpenAI — טקסט וקול",
  anthropic: "Anthropic Claude — טקסט",
  xai: "xAI Grok — טקסט ווידאו",
  shotstack: "Shotstack — רינדור וידאו",
  pexels: "Pexels — מדיה",
  freesound: "Freesound — אפקטים קוליים",
  postgresql: "מסד הנתונים PostgreSQL",
  redis: "Redis",
  api: "תשתית Reelmino — שרת API",
  worker: "מעבד המשימות"
};

export type ProviderCategory = "PAID_PROVIDER" | "SYSTEM_INFRASTRUCTURE";

export interface ProviderInventoryEntry {
  provider: string;
  displayName: string;
  company: string;
  capability: string;
  category: ProviderCategory;
  configured: boolean;
  expectedFromRecentUsage: boolean;
}

const PAID_PROVIDER_DEFINITIONS = [
  {
    provider: "gemini",
    company: "Google AI",
    capability: "יצירת טקסט, תמונות, מוזיקה, קריינות ווידאו באמצעות Gemini, Omni ו‑Veo",
    envKeys: ["GEMINI_API_KEY", "GOOGLE_AI_API_KEY", "GOOGLE_API_KEY"],
    credentialPattern: /gemini|google/i
  },
  {
    provider: "gcs",
    company: "Google Cloud",
    capability: "אחסון קבצי מקור ותוצרי וידאו ב‑Google Cloud Storage",
    envKeys: ["GCS_BUCKET"],
    credentialPattern: /gcs|google.*storage|cloud.*storage/i
  },
  {
    provider: "fal",
    company: "fal.ai",
    capability: "רינדור וידאו במודלי Kling, Wan, Hailuo, Seedance ו‑Luma",
    envKeys: ["FAL_API_KEY"],
    credentialPattern: /fal|kling|wan|hailuo|seedance|luma/i
  },
  {
    provider: "heygen",
    company: "HeyGen",
    capability: "יצירת וידאו וסנכרון שפתיים",
    envKeys: ["HEYGEN_API_KEY"],
    credentialPattern: /heygen/i
  },
  {
    provider: "runway",
    company: "Runway",
    capability: "רינדור וידאו במודל Grok Imagine 1.5 Lite דרך Runway API",
    envKeys: ["RUNWAYML_API_SECRET", "RUNWAY_API_KEY"],
    credentialPattern: /runway/i
  },
  {
    provider: "elevenlabs",
    company: "ElevenLabs",
    capability: "שכפול קול וקריינות",
    envKeys: ["ELEVENLABS_API_KEY"],
    credentialPattern: /eleven/i
  },
  {
    provider: "zernio",
    company: "Zernio",
    capability: "פרסום סרטונים קצרים לטיקטוק ול-X",
    envKeys: ["ZERNIO_API_KEY"],
    credentialPattern: /zernio/i
  },
  {
    provider: "creem",
    company: "Creem",
    capability: "גבייה, מנויים ובדיקת תוכן (Moderation) לפני יצירה",
    envKeys: ["CREEM_API_KEY"],
    credentialPattern: /creem/i
  },
  {
    provider: "openai",
    company: "OpenAI",
    capability: "יצירת טקסט וקריינות",
    envKeys: ["OPENAI_API_KEY"],
    credentialPattern: /openai|gpt/i
  },
  {
    provider: "anthropic",
    company: "Anthropic",
    capability: "יצירת טקסט באמצעות Claude",
    envKeys: ["ANTHROPIC_API_KEY"],
    credentialPattern: /anthropic|claude/i
  },
  {
    provider: "xai",
    company: "xAI",
    capability: "יצירת טקסט ווידאו באמצעות Grok",
    envKeys: ["XAI_API_KEY"],
    credentialPattern: /(^|[^a-z])xai|grok(?!_imagine)/i
  },
  {
    provider: "shotstack",
    company: "Shotstack",
    capability: "עריכה ורינדור וידאו",
    envKeys: ["SHOTSTACK_API_KEY"],
    credentialPattern: /shotstack/i
  },
  {
    provider: "pexels",
    company: "Pexels",
    capability: "חיפוש תמונות וסרטוני מלאי",
    envKeys: ["PEXELS_API_KEY"],
    credentialPattern: /pexels/i
  },
  {
    provider: "freesound",
    company: "Freesound",
    capability: "חיפוש אפקטים וקובצי קול",
    envKeys: ["FREESOUND_API_KEY", "FREESOUND_CLIENT_SECRET"],
    credentialPattern: /freesound/i
  }
] as const;

const SYSTEM_INVENTORY: ProviderInventoryEntry[] = [
  {
    provider: "api",
    displayName: providerNameHe("api"),
    company: "Reelmino",
    capability: "API פנימי לאפליקציות ולניהול",
    category: "SYSTEM_INFRASTRUCTURE",
    configured: true,
    expectedFromRecentUsage: false
  },
  {
    provider: "worker",
    displayName: providerNameHe("worker"),
    company: "Reelmino",
    capability: "עיבוד משימות היצירה ברקע",
    category: "SYSTEM_INFRASTRUCTURE",
    configured: true,
    expectedFromRecentUsage: false
  },
  {
    provider: "postgresql",
    displayName: providerNameHe("postgresql"),
    company: "PostgreSQL",
    capability: "מסד הנתונים של המערכת",
    category: "SYSTEM_INFRASTRUCTURE",
    configured: true,
    expectedFromRecentUsage: false
  },
  {
    provider: "redis",
    displayName: providerNameHe("redis"),
    company: "Redis",
    capability: "תורים ומצב זמני של משימות",
    category: "SYSTEM_INFRASTRUCTURE",
    configured: true,
    expectedFromRecentUsage: false
  }
];

export function providerNameHe(provider: string): string {
  return PROVIDER_NAMES_HE[provider.toLowerCase()] ?? provider;
}

function recommendedAction(provider: string, severity: ProviderAlertSeverity, code: string): string {
  if (severity === "RECOVERY") return "לא נדרשת פעולה. האירוע נפתר ונשמר לצורכי מעקב.";
  if (code === "not_configured") return "יש להגדיר פרטי גישה רק אם השירות אמור להיות פעיל.";
  if (code === "upload_permission_denied")
    return "יש להעניק לחשבון השירות הרשאת storage.objects.create בדלי שהוגדר.";
  if (code.startsWith("http_401") || code.startsWith("http_403"))
    return "יש לבדוק שמפתח ה‑API תקף ושיש לו הרשאות לקריאת נתוני המנוי.";
  if (officialBillingUrl(provider))
    return "יש לבדוק את החשבון באתר הרשמי; טעינת כסף נדרשת רק אם האתר מציג יתרה או מכסה נמוכה.";
  return "יש לבדוק הרשאות, מכסה וזמינות של השירות.";
}

function alertTitle(provider: string, severity: ProviderAlertSeverity): string {
  const level = severity === "CRITICAL" ? "תקלה קריטית" : severity === "WARNING" ? "אזהרה" : "התקלה נפתרה";
  return `${providerNameHe(provider)} — ${level}`;
}

function alertMessage(provider: string, severity: ProviderAlertSeverity, code: string, custom?: string): string {
  if (code === "cannot_produce" && custom) return custom;
  if (severity === "RECOVERY") return `${providerNameHe(provider)} חזר לפעילות תקינה.`;
  if (code === "upload_permission_denied") return "אין הרשאה להעלות קבצים לדלי האחסון שהוגדר.";
  if (code === "not_configured") return "השירות לא הוגדר.";
  if (code.startsWith("http_401")) return "פרטי הגישה נדחו על ידי השירות.";
  if (code.startsWith("http_403")) return "פרטי הגישה תקפים, אך חסרה הרשאה לביצוע הבדיקה.";
  if (code.startsWith("threshold_"))
    return `היתרה או המכסה של ${providerNameHe(provider)} ירדה מתחת לסף שהוגדר.`;
  return `בדיקת הזמינות של ${providerNameHe(provider)} נכשלה.`;
}

async function sendPushForAlert(alertId: string): Promise<void> {
  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!projectId || !clientEmail || !privateKey) return;
  const [{ cert, getApps, initializeApp }, { getMessaging }] = await Promise.all([
    import("firebase-admin/app"),
    import("firebase-admin/messaging")
  ]);
  const app =
    getApps()[0] ??
    initializeApp({
      credential: cert({ projectId, clientEmail, privateKey })
    });
  const alert = await prisma.providerAlert.findUnique({
    where: { id: alertId },
    include: { monitor: true }
  });
  if (!alert) return;
  const devices = await prisma.adminDevice.findMany({
    where: { revokedAt: null, fcmToken: { not: null }, user: { role: "ADMIN" } },
    select: { fcmToken: true }
  });
  const tokens = devices.flatMap((device) => (device.fcmToken ? [device.fcmToken] : []));
  if (!tokens.length) return;
  const result = await getMessaging(app).sendEachForMulticast({
    tokens,
    notification: { title: alert.title, body: alert.message },
    data: {
      alertId: alert.id,
      provider: alert.monitor.provider,
      severity: alert.severity
    },
    android: { priority: alert.severity === "CRITICAL" ? "high" : "normal" }
  });
  const invalid = result.responses.flatMap((item, index) => {
    const token = tokens[index];
    return token &&
      !item.success &&
      (item.error?.code === "messaging/registration-token-not-registered" ||
        item.error?.code === "messaging/invalid-registration-token")
      ? [token]
      : [];
  });
  await Promise.all([
    prisma.providerAlert.update({ where: { id: alert.id }, data: { pushSentAt: new Date() } }),
    invalid.length
      ? prisma.adminDevice.updateMany({ where: { fcmToken: { in: invalid } }, data: { fcmToken: null } })
      : Promise.resolve()
  ]);
}

async function sendCapacityEmail(subject: string, text: string): Promise<void> {
  const { sendProductionFailureEmail } = await import("@studio/auth");
  await sendProductionFailureEmail({ subject, text });
}

function capacityNotice(reading: ProviderReading): { subject: string; text: string } | null {
  const rate = usdPerSecondForProvider(reading.provider);
  const meter = meterVideos({
    balance: reading.value,
    unit: reading.unit ?? null,
    usdPerSecond: rate.usdPerSecond
  });
  const billingFailure = reading.errorCode === "http_402" || reading.errorCode === "billing_failure";
  const required = rate.activeModel || reading.provider === "gemini";
  const missingKey =
    required &&
    (reading.source === "not_configured" ||
      reading.source === "optional_not_configured" ||
      reading.operationalStatus === "NOT_CONFIGURED");
  if (missingKey) {
    const active = resolveRenderProfile();
    return productionBlockedNotice({
      modelLabel: active.labelHe || active.label,
      providerName: providerNameHe(reading.provider),
      reason: "not_configured",
      adminUrl: process.env.ADMIN_URL?.trim() || "https://admin.reelmino.com"
    });
  }
  const depleted =
    reading.value !== null &&
    reading.value <= 0 &&
    (reading.metricType === "BALANCE" || reading.metricType === "QUOTA");
  if (
    !depleted &&
    !capacityStopsProduction({
      kind: meter.kind,
      videosRemaining: meter.videosRemaining,
      billingFailure,
      requiredForActiveVideo: required
    })
  ) {
    return null;
  }
  const balanceLabel = reading.value === null ? "" : `${reading.value} ${reading.unit ?? ""}`.trim();
  return capacityAlertCopy({
    providerName: providerNameHe(reading.provider),
    videosRemaining: depleted ? 0 : meter.videosRemaining,
    videoSeconds: meter.videoSeconds,
    costPerVideoUsd: meter.costPerVideoUsd,
    balanceLabel,
    billingUrl: reading.billingUrl ?? officialBillingUrl(reading.provider),
    billingFailure: billingFailure || depleted,
    adminUrl: process.env.ADMIN_URL?.trim() || "https://admin.reelmino.com"
  });
}

async function upsertAlert(input: {
  monitorId: string;
  provider: string;
  severity: ProviderAlertSeverity;
  code: string;
  message: string;
  sourceEvent: string;
  emailSubject?: string;
}) {
  const now = new Date();
  const key = fingerprint(input.provider, input.code);
  const existing = await prisma.providerAlert.findUnique({ where: { fingerprint: key } });
  const cooldownMs = Number(process.env.PROVIDER_ALERT_COOLDOWN_MS ?? 900_000);
  const shouldPush =
    !existing ||
    existing.status === "RESOLVED" ||
    existing.severity !== input.severity ||
    !existing.pushSentAt ||
    now.getTime() - existing.pushSentAt.getTime() >= cooldownMs;
  // Capacity emails (e.g. "Gemini credit is depleted") repeat at most every few hours, even if
  // a health check briefly resolved the alert in between.
  const emailCooldownMs = Number(process.env.PROVIDER_ALERT_EMAIL_COOLDOWN_MS ?? 3 * 3_600_000);
  const emailedRecently =
    Boolean(input.emailSubject) &&
    Boolean(existing?.pushSentAt) &&
    existing!.severity === input.severity &&
    now.getTime() - existing!.pushSentAt!.getTime() < emailCooldownMs;
  const alert = await prisma.providerAlert.upsert({
    where: { fingerprint: key },
    create: {
      monitorId: input.monitorId,
      severity: input.severity,
      status: input.severity === "RECOVERY" ? "RESOLVED" : "OPEN",
      fingerprint: key,
      title: alertTitle(input.provider, input.severity),
      message: alertMessage(input.provider, input.severity, input.code, input.message),
      recommendedAction: recommendedAction(input.provider, input.severity, input.code),
      sourceEvent: input.sourceEvent,
      metadata: { technicalMessage: redact(input.message), errorCode: input.code }
    },
    update: {
      severity: input.severity,
      status: input.severity === "RECOVERY" ? "RESOLVED" : "OPEN",
      lastSeenAt: now,
      resolvedAt: input.severity === "RECOVERY" ? now : null,
      acknowledgedAt: null,
      acknowledgedById: null,
      occurrenceCount: { increment: 1 },
      title: alertTitle(input.provider, input.severity),
      message: alertMessage(input.provider, input.severity, input.code, input.message),
      recommendedAction: recommendedAction(input.provider, input.severity, input.code),
      metadata: { technicalMessage: redact(input.message), errorCode: input.code },
      sourceEvent: input.sourceEvent,
      ...(shouldPush && !emailedRecently ? { pushSentAt: null } : {})
    }
  });
  if (shouldPush) {
    await sendPushForAlert(alert.id).catch(() => undefined);
    if (input.emailSubject && !emailedRecently) {
      await sendCapacityEmail(input.emailSubject, alert.message).catch((error) => {
        console.error("capacity alert email failed", error);
      });
      await prisma.providerAlert.update({ where: { id: alert.id }, data: { pushSentAt: new Date() } });
    }
  }
  return alert;
}

async function recoverAlerts(monitorId: string, provider: string) {
  const open = await prisma.providerAlert.findMany({
    where: {
      monitorId,
      status: { in: ["OPEN", "ACKNOWLEDGED"] },
      severity: { in: ["WARNING", "CRITICAL"] },
      sourceEvent: { notIn: ["capacity", "low_balance"] }
    }
  });
  if (!open.length) return;
  await prisma.providerAlert.updateMany({
    where: { id: { in: open.map((alert) => alert.id) } },
    data: { status: "RESOLVED", resolvedAt: new Date() }
  });
  await upsertAlert({
    monitorId,
    provider,
    severity: "RECOVERY",
    code: "recovery",
    message: `${provider} has recovered.`,
    sourceEvent: "poll"
  });
}

/**
 * Mail once per vendor per calendar day when a readable balance is under its threshold.
 * Uses the same mail transport as a blocked-customer alert. A failed send is not recorded,
 * so the next poll tries again.
 */
async function maybeEmailLowBalance(reading: ProviderReading, monitorId: string): Promise<void> {
  if (!isLowBalanceVendor(reading.provider)) return;
  const decision = evaluateLowBalance(reading);
  const key = fingerprint(reading.provider.toLowerCase(), "low_balance");
  const existing = await prisma.providerAlert.findUnique({ where: { fingerprint: key } });
  const action = lowBalanceAlertAction(decision, warnedDayFromMetadata(existing?.metadata), reading.healthy);
  if (action === "leave") return;
  if (action === "resolve") {
    if (existing && (existing.status === "OPEN" || existing.status === "ACKNOWLEDGED")) {
      await prisma.providerAlert.update({
        where: { fingerprint: key },
        data: { status: "RESOLVED", resolvedAt: new Date(), severity: "RECOVERY" }
      });
    }
    return;
  }
  const email = lowBalanceEmail(decision!);
  if (action === "send") {
    const { sendProductionFailureEmail } = await import("@studio/auth");
    await sendProductionFailureEmail({ subject: email.subject, text: email.text });
    console.log(`[balance] mailed ${email.subject} (${decision!.remainingLabel})`);
  }
  const metadata = {
    warnedDay: action === "send" ? decision!.day : warnedDayFromMetadata(existing?.metadata) ?? decision!.day,
    remaining: decision!.remaining,
    unit: decision!.unit,
    threshold: decision!.threshold,
    videosRemaining: decision!.videosRemaining
  };
  const recommendedAction = `Add funds: ${decision!.billingUrl}`;
  await prisma.providerAlert.upsert({
    where: { fingerprint: key },
    create: {
      monitorId,
      severity: "WARNING",
      status: "OPEN",
      fingerprint: key,
      title: email.subject,
      message: email.text,
      recommendedAction,
      sourceEvent: "low_balance",
      pushSentAt: new Date(),
      metadata
    },
    update: {
      monitorId,
      severity: "WARNING",
      status: "OPEN",
      title: email.subject,
      message: email.text,
      recommendedAction,
      sourceEvent: "low_balance",
      lastSeenAt: new Date(),
      resolvedAt: null,
      metadata,
      ...(action === "send" ? { pushSentAt: new Date(), occurrenceCount: { increment: 1 } } : {})
    }
  });
}

export async function persistProviderReading(reading: ProviderReading) {
  const monitor = await prisma.providerMonitor.upsert({
    where: { provider: reading.provider },
    create: {
      provider: reading.provider,
      displayName: reading.displayName,
      metricType: reading.metricType,
      unit: reading.unit,
      source: reading.source,
      sourceRealtime: reading.sourceRealtime,
      billingUrl: officialBillingUrl(reading.provider)
    },
    update: {
      displayName: reading.displayName,
      metricType: reading.metricType,
      unit: reading.unit,
      source: reading.source,
      sourceRealtime: reading.sourceRealtime,
      billingUrl: officialBillingUrl(reading.provider)
    }
  });
  const recent = await prisma.providerSnapshot.findFirst({
    where: {
      monitorId: monitor.id,
      value: { not: null },
      checkedAt: { gte: new Date(Date.now() - 24 * 3_600_000) }
    },
    orderBy: { checkedAt: "asc" }
  });
  const consumed =
    recent?.value !== null && reading.value !== null ? Math.max(0, (recent?.value ?? 0) - reading.value) : 0;
  const elapsed = recent ? Math.max(1 / 60, (Date.now() - recent.checkedAt.getTime()) / 3_600_000) : 0;
  const runway =
    reading.metricType === "BALANCE" || reading.metricType === "QUOTA"
      ? calculateRunwayHours(reading.value, consumed, elapsed)
      : null;
  const errorMessage = redact(reading.errorMessage);
  const details = {
    ...(reading.details ?? {}),
    operationalStatus: reading.operationalStatus ?? (reading.healthy ? "HEALTHY" : "DEGRADED")
  };
  await prisma.$transaction([
    prisma.providerSnapshot.create({
      data: {
        monitorId: monitor.id,
        value: reading.value,
        healthy: reading.healthy,
        source: reading.source,
        sourceRealtime: reading.sourceRealtime,
        estimatedRunwayHours: runway,
        details: details as Prisma.InputJsonValue,
        errorCode: reading.errorCode,
        errorMessage
      }
    }),
    prisma.providerMonitor.update({
      where: { id: monitor.id },
      data: {
        lastValue: reading.value,
        lastCheckedAt: new Date(),
        ...(reading.healthy
          ? { lastHealthyAt: new Date(), lastErrorCode: null, lastErrorMessage: null }
          : {}),
        ...(!reading.healthy
          ? { lastErrorCode: reading.errorCode ?? "provider_error", lastErrorMessage: errorMessage }
          : {}),
        estimatedRunwayHours: runway
      }
    })
  ]);
  const notice = capacityNotice(reading);
  if (notice) {
    await upsertAlert({
      monitorId: monitor.id,
      provider: reading.provider,
      severity: "CRITICAL",
      code: "cannot_produce",
      message: notice.text,
      sourceEvent: "capacity",
      emailSubject: notice.subject
    });
  } else {
    // A plain health check (e.g. Gemini's model list) cannot see prepaid credit. Do not close
    // the "cannot produce" alert on it while a billing failure is still unexplained.
    const stillBlocked =
      reading.source !== "runtime_event" &&
      !(reading.value !== null && reading.value > 0) &&
      (await unrecoveredBillingFailureAt(reading.provider, 24 * 3_600_000).catch(() => null)) !== null;
    if (!stillBlocked) {
      await prisma.providerAlert.updateMany({
        where: { monitorId: monitor.id, sourceEvent: "capacity", status: { in: ["OPEN", "ACKNOWLEDGED"] } },
        data: { status: "RESOLVED", resolvedAt: new Date() }
      });
    }
  }
  const severity = severityForReading(reading, {
    warning: monitor.warningThreshold,
    critical: monitor.criticalThreshold
  });
  if (severity) {
    await upsertAlert({
      monitorId: monitor.id,
      provider: reading.provider,
      severity,
      code: reading.errorCode ?? `threshold_${severity.toLowerCase()}`,
      message: errorMessage ?? `${reading.displayName} crossed its ${severity.toLowerCase()} threshold.`,
      sourceEvent: reading.sourceEvent ?? "poll"
    });
  } else if (reading.healthy) {
    await recoverAlerts(monitor.id, reading.provider);
  }
  await maybeEmailLowBalance(reading, monitor.id).catch((error) => {
    console.error("low balance warning email failed", error);
  });
  return monitor;
}

export async function recordProviderFailure(input: {
  provider: string;
  code: string;
  message: string;
  sourceEvent?: string;
}) {
  const reading: ProviderReading = {
    provider: input.provider.toLowerCase(),
    displayName: input.provider,
    metricType: "SERVICE_HEALTH",
    value: null,
    healthy: false,
    source: "runtime_event",
    sourceRealtime: true,
    errorCode: input.code,
    errorMessage: input.message,
    sourceEvent: input.sourceEvent ?? "runtime"
  };
  await persistProviderReading(reading);
}

async function jsonRequest(
  url: string,
  headers: Record<string, string>
): Promise<{ ok: boolean; status: number; body: any }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { headers, signal: controller.signal });
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, body };
  } finally {
    clearTimeout(timeout);
  }
}

function apiFailureReason(body: any): string | undefined {
  const candidate =
    body?.detail?.message ?? body?.detail ?? body?.message ?? body?.error?.message ?? body?.error;
  return typeof candidate === "string" ? redact(candidate) : undefined;
}

async function estimatedInternalSpendNis24h(types: CostActivityType[]): Promise<number | null> {
  if (!types.length) return null;
  const result = await prisma.costEvent.aggregate({
    where: { activityType: { in: types }, startedAt: { gte: new Date(Date.now() - 24 * 3_600_000) } },
    _sum: { costNis: true }
  });
  return result._sum.costNis ?? 0;
}

async function estimatedProviderSpendNis24h(provider: string, types: CostActivityType[]): Promise<number> {
  if (types.length) return (await estimatedInternalSpendNis24h(types)) ?? 0;
  const definition = PAID_PROVIDER_DEFINITIONS.find((candidate) => candidate.provider === provider);
  if (!definition) return 0;
  const events = await prisma.costEvent.findMany({
    where: { startedAt: { gte: new Date(Date.now() - 24 * 3_600_000) } },
    select: { model: true, metadata: true, costNis: true }
  });
  return events.reduce((sum, event) => {
    const text = `${event.model ?? ""} ${JSON.stringify(event.metadata ?? {})}`;
    return definition.credentialPattern.test(text) ? sum + event.costNis : sum;
  }, 0);
}

type InventoryCredential = {
  provider: string;
  displayName: string;
  enabled: boolean;
  encryptedKey: string | null;
};
type InventoryUsage = { activityType: CostActivityType; model: string | null; metadata: Prisma.JsonValue };

function usageText(usage: InventoryUsage): string {
  return `${usage.activityType} ${usage.model ?? ""} ${JSON.stringify(usage.metadata ?? {})}`.toLowerCase();
}

export function buildProviderInventory(
  credentials: InventoryCredential[],
  usage: InventoryUsage[],
  env: NodeJS.ProcessEnv = process.env
): ProviderInventoryEntry[] {
  return PAID_PROVIDER_DEFINITIONS.flatMap((definition) => {
    const configuredInEnv = definition.envKeys.some((key) => Boolean(env[key]?.trim()));
    const configuredInDb = credentials.some(
      (credential) =>
        credential.enabled &&
        Boolean(credential.encryptedKey) &&
        definition.credentialPattern.test(`${credential.provider} ${credential.displayName}`)
    );
    const expectedFromRecentUsage = usage.some((event) => {
      const text = usageText(event);
      if (definition.provider === "gemini") {
        const attributedElsewhere = PAID_PROVIDER_DEFINITIONS.some(
          (candidate) =>
            !["gemini", "gcs"].includes(candidate.provider) && candidate.credentialPattern.test(text)
        );
        return (
          (/^gemini_/.test(event.activityType) || /^veo_/.test(event.activityType)) && !attributedElsewhere
        );
      }
      if (definition.provider === "gcs") return /^gcs_/.test(event.activityType);
      return definition.credentialPattern.test(text);
    });
    const configured = configuredInEnv || configuredInDb;
    if (!configured && !expectedFromRecentUsage) return [];
    return [
      {
        provider: definition.provider,
        displayName: providerNameHe(definition.provider),
        company: definition.company,
        capability: definition.capability,
        category: "PAID_PROVIDER" as const,
        configured,
        expectedFromRecentUsage
      }
    ];
  });
}

export async function getProviderInventory(): Promise<ProviderInventoryEntry[]> {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [credentials, usage] = await Promise.all([
    prisma.providerCredential.findMany({
      where: { enabled: true },
      select: { provider: true, displayName: true, enabled: true, encryptedKey: true }
    }),
    prisma.costEvent.findMany({
      where: { startedAt: { gte: since } },
      select: { activityType: true, model: true, metadata: true },
      distinct: ["activityType", "model"]
    })
  ]);
  return [...buildProviderInventory(credentials, usage), ...SYSTEM_INVENTORY];
}

function envHealthAdapter(config: {
  provider: string;
  displayName: string;
  envKey: string;
  url?: string;
  headers?: () => Record<string, string>;
  parseValue?: (body: any) => number | null;
  parseMetricType?: (body: any) => ProviderMetricType;
  parseUnit?: (body: any) => string | undefined;
  metricType?: ProviderMetricType;
  unit?: string;
  source?: string;
  optional?: boolean;
  balanceUnavailableReason?: string;
  parseDetails?: (body: any) => Record<string, unknown>;
  internalCostTypes?: CostActivityType[];
  configured?: boolean;
  expectedFromRecentUsage?: boolean;
}): ProviderMonitorAdapter {
  return {
    provider: config.provider,
    async read() {
      const configured = config.configured ?? Boolean(process.env[config.envKey]?.trim());
      if (!configured) {
        const optional = config.optional === true && !config.expectedFromRecentUsage;
        return {
          provider: config.provider,
          displayName: config.displayName,
          metricType: config.metricType ?? "SERVICE_HEALTH",
          value: null,
          unit: config.unit,
          healthy: optional,
          source: optional ? "optional_not_configured" : "not_configured",
          sourceRealtime: true,
          operationalStatus: optional ? "DISABLED" : "NOT_CONFIGURED",
          details: {
            configured: false,
            optional,
            balanceUnavailableReason: config.balanceUnavailableReason
          },
          errorCode: optional ? undefined : "not_configured",
          errorMessage: optional ? undefined : `${config.envKey} is not configured`
        };
      }
      if (!config.url) {
        return {
          provider: config.provider,
          displayName: config.displayName,
          metricType: config.metricType ?? "SERVICE_HEALTH",
          value: null,
          unit: config.unit,
          healthy: true,
          source: "configuration_check",
          sourceRealtime: true,
          operationalStatus: "HEALTHY",
          details: {
            configured: true,
            balanceUnavailableReason: config.balanceUnavailableReason,
            estimatedCostNis24h: await estimatedProviderSpendNis24h(
              config.provider,
              config.internalCostTypes ?? []
            )
          }
        };
      }
      const result = await jsonRequest(config.url, config.headers?.() ?? {});
      const reason = apiFailureReason(result.body);
      return {
        provider: config.provider,
        displayName: config.displayName,
        metricType: config.parseMetricType?.(result.body) ?? config.metricType ?? "SERVICE_HEALTH",
        value: config.parseValue?.(result.body) ?? null,
        unit: config.parseUnit?.(result.body) ?? config.unit,
        healthy: result.ok,
        source: config.source ?? "official_api",
        sourceRealtime: true,
        operationalStatus: result.ok ? "HEALTHY" : "DEGRADED",
        details: {
          configured: true,
          httpStatus: result.status,
          balanceUnavailableReason: config.balanceUnavailableReason,
          ...(config.parseDetails?.(result.body) ?? {}),
          estimatedCostNis24h: await estimatedProviderSpendNis24h(
            config.provider,
            config.internalCostTypes ?? []
          ),
          ...(reason ? { failureReason: reason } : {})
        },
        errorCode: result.ok ? undefined : `http_${result.status}`,
        errorMessage: result.ok
          ? undefined
          : `${config.displayName} request failed (HTTP ${result.status})${reason ? `: ${reason}` : ""}`
      };
    }
  };
}

export function parseFalBilling(body: any): {
  value: number | null;
  unit?: string;
  details: Record<string, unknown>;
} {
  const balance = body?.credits?.current_balance;
  if (typeof balance === "number") {
    const currency = String(body.credits.currency ?? "USD").toUpperCase();
    return {
      value: balance,
      unit: currency,
      details: {
        username: typeof body.username === "string" ? body.username : null,
        currency
      }
    };
  }
  return {
    value: null,
    details: {
      balanceUnavailableReason: "fal לא החזיר יתרת קרדיטים. למפתח צריכה להיות הרשאת חיוב."
    }
  };
}

export function parseHeygenBilling(body: any): {
  metricType: ProviderMetricType;
  value: number | null;
  unit?: string;
  details: Record<string, unknown>;
} {
  const data = body?.data ?? {};
  if (data.billing_type === "wallet" && typeof data.wallet?.remaining_balance === "number") {
    const currency = String(data.wallet.currency ?? "credits").toUpperCase();
    return {
      metricType: currency === "USD" ? "BALANCE" : "QUOTA",
      value: data.wallet.remaining_balance,
      unit: currency,
      details: {
        billingType: "wallet",
        autoReloadEnabled: data.wallet.auto_reload?.enabled === true,
        ...(currency === "USD" ? {} : { balanceUnavailableReason: "ארנק HeyGen נקוב בקרדיטים, לא בכסף." })
      }
    };
  }
  if (data.billing_type === "subscription") {
    const premium = data.subscription?.credits?.premium_credits?.remaining;
    const addOn = data.subscription?.credits?.add_on_credits?.remaining;
    const values = [premium, addOn].filter((value): value is number => typeof value === "number");
    return {
      metricType: "QUOTA",
      value: values.length ? values.reduce((sum, value) => sum + value, 0) : null,
      unit: "credits",
      details: {
        billingType: "subscription",
        plan: data.subscription?.plan ?? null,
        premiumCreditsRemaining: typeof premium === "number" ? premium : null,
        addOnCreditsRemaining: typeof addOn === "number" ? addOn : null,
        balanceUnavailableReason: "חשבון המנוי של HeyGen מספק קרדיטים שנותרו, לא יתרה כספית."
      }
    };
  }
  if (data.billing_type === "usage_based") {
    const current = data.usage_based?.spending_current_usd;
    const cap = data.usage_based?.spending_cap_usd;
    return {
      metricType: "QUOTA",
      value: typeof current === "number" && typeof cap === "number" ? Math.max(0, cap - current) : null,
      unit: "USD spending capacity",
      details: {
        billingType: "usage_based",
        spendingCurrentUsd: typeof current === "number" ? current : null,
        spendingCapUsd: typeof cap === "number" ? cap : null,
        remainingCredits:
          typeof data.usage_based?.remaining_credits === "number" ? data.usage_based.remaining_credits : null,
        balanceUnavailableReason: "זהו מרווח עד תקרת הוצאה, לא כסף ששולם מראש."
      }
    };
  }
  return {
    metricType: "BILLING_HEALTH",
    value: null,
    details: {
      billingType: data.billing_type ?? null,
      balanceUnavailableReason: "סוג החיוב אינו מספק יתרה כספית."
    }
  };
}

/** Runway credits are prepaid at $0.01 each; GET /v1/organization returns the live balance. */
export const RUNWAY_CREDIT_USD = 0.01;

export function parseRunwayOrganization(body: any): {
  value: number | null;
  details: Record<string, unknown>;
} {
  const credits = typeof body?.creditBalance === "number" ? body.creditBalance : null;
  const models = (body?.tier?.models ?? {}) as Record<string, { maxDailyGenerations?: number; maxConcurrentGenerations?: number }>;
  const usage = (body?.usage?.models ?? {}) as Record<string, { dailyGenerations?: number }>;
  const grok = models.grok_imagine_1_5_lite ?? null;
  const dailyGenerations = Object.values(usage).reduce(
    (sum, entry) => sum + (typeof entry?.dailyGenerations === "number" ? entry.dailyGenerations : 0),
    0
  );
  return {
    value: credits === null ? null : Math.round(credits * RUNWAY_CREDIT_USD * 100) / 100,
    details: {
      creditBalance: credits,
      maxMonthlyCreditSpend:
        typeof body?.tier?.maxMonthlyCreditSpend === "number" ? body.tier.maxMonthlyCreditSpend : null,
      dailyGenerations,
      grokDailyGenerations: usage.grok_imagine_1_5_lite?.dailyGenerations ?? 0,
      grokMaxDailyGenerations: grok?.maxDailyGenerations ?? null,
      grokMaxConcurrentGenerations: grok?.maxConcurrentGenerations ?? null
    }
  };
}

export async function createDefaultMonitorAdapters(
  runtime: "api" | "worker" = "worker"
): Promise<ProviderMonitorAdapter[]> {
  const inventory = await getProviderInventory();
  const inventoryByProvider = new Map(inventory.map((entry) => [entry.provider, entry]));
  const geminiKey = () =>
    process.env.GEMINI_API_KEY ?? process.env.GOOGLE_AI_API_KEY ?? process.env.GOOGLE_API_KEY ?? "";
  const runwaySecret = () => process.env.RUNWAYML_API_SECRET?.trim() || process.env.RUNWAY_API_KEY?.trim() || "";
  const paidAdapter = (config: Parameters<typeof envHealthAdapter>[0]) => {
    const entry = inventoryByProvider.get(config.provider);
    return envHealthAdapter({
      ...config,
      configured: entry?.configured ?? false,
      expectedFromRecentUsage: entry?.expectedFromRecentUsage ?? false
    });
  };
  const adapters: ProviderMonitorAdapter[] = [
    paidAdapter({
      provider: "gemini",
      displayName: "Gemini / Omni / Veo",
      envKey: process.env.GEMINI_API_KEY
        ? "GEMINI_API_KEY"
        : process.env.GOOGLE_AI_API_KEY
          ? "GOOGLE_AI_API_KEY"
          : "GOOGLE_API_KEY",
      url: geminiKey()
        ? `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(geminiKey())}`
        : undefined,
      balanceUnavailableReason: "גוגל לא מוסרת את יתרת התשלום מראש דרך ה-API. הסכום ששולם נראה רק במסך החיוב של Gemini.",
      internalCostTypes: ["veo_video", "gemini_tts", "gemini_image", "gemini_text", "gemini_music"]
    }),
    {
      provider: "gcs",
      async read() {
        try {
          const bucket = await checkGcsBucket();
          const spend = await estimatedInternalSpendNis24h(["gcs_upload", "gcs_storage"]);
          return {
            provider: "gcs",
            displayName: "Google Cloud Storage",
            metricType: "SERVICE_HEALTH",
            value: null,
            healthy: bucket.uploadAllowed,
            source: "gcs_iam_permission_test",
            sourceRealtime: true,
            operationalStatus: bucket.uploadAllowed ? "HEALTHY" : "PERMISSION_ERROR",
            details: {
              ...bucket,
              configured: true,
              estimatedCostNis24h: spend,
              balanceUnavailableReason:
                "Google Cloud מחייב לפי שימוש ואינו מספק יתרת ארנק לדלי דרך Storage API."
            },
            errorCode: bucket.uploadAllowed ? undefined : "upload_permission_denied",
            errorMessage: bucket.uploadAllowed
              ? undefined
              : `Service account lacks ${bucket.checkedPermission} on the configured bucket`
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : "GCS check failed";
          const bucketGetOnly = /storage\.buckets\.get/i.test(message);
          return {
            provider: "gcs",
            displayName: "Google Cloud Storage",
            metricType: "SERVICE_HEALTH",
            value: null,
            healthy: bucketGetOnly,
            source: "gcs_iam_permission_test",
            sourceRealtime: true,
            operationalStatus: bucketGetOnly ? "DEGRADED" : "PERMISSION_ERROR",
            details: {
              configured: true,
              metadataPermissionMissing: bucketGetOnly,
              failureReason: message,
              balanceUnavailableReason:
                "Google Cloud מחייב לפי שימוש ואינו מספק יתרת ארנק לדלי דרך Storage API."
            },
            errorCode: bucketGetOnly ? undefined : "gcs_permission_check_failed",
            errorMessage: bucketGetOnly ? undefined : message
          };
        }
      }
    },
    paidAdapter({
      provider: "fal",
      displayName: "fal.ai",
      envKey: "FAL_API_KEY",
      url: process.env.FAL_API_KEY ? "https://api.fal.ai/v1/account/billing?expand=credits" : undefined,
      headers: () => ({ Authorization: `Key ${process.env.FAL_API_KEY ?? ""}` }),
      parseValue: (body) => parseFalBilling(body).value,
      parseUnit: (body) => parseFalBilling(body).unit,
      parseDetails: (body) => parseFalBilling(body).details,
      metricType: "BALANCE",
      unit: "USD",
      optional: true,
      balanceUnavailableReason: "fal לא החזיר יתרת קרדיטים. למפתח צריכה להיות הרשאת חיוב."
    }),
    paidAdapter({
      provider: "heygen",
      displayName: "HeyGen",
      envKey: "HEYGEN_API_KEY",
      url: process.env.HEYGEN_API_KEY ? heygenBalanceUrl() : undefined,
      headers: () => ({ "X-Api-Key": process.env.HEYGEN_API_KEY ?? "" }),
      parseValue: (body) => parseHeygenBilling(body).value,
      parseMetricType: (body) => parseHeygenBilling(body).metricType,
      parseUnit: (body) => parseHeygenBilling(body).unit,
      parseDetails: (body) => parseHeygenBilling(body).details,
      optional: true,
      balanceUnavailableReason: "סוג החיוב בחשבון קובע אם HeyGen מספק כסף, קרדיטים או תקרת הוצאה."
    }),
    paidAdapter({
      provider: "runway",
      displayName: "Runway",
      envKey: process.env.RUNWAYML_API_SECRET ? "RUNWAYML_API_SECRET" : "RUNWAY_API_KEY",
      url: runwaySecret() ? `${(process.env.RUNWAY_API_BASE ?? "https://api.dev.runwayml.com").replace(/\/$/, "")}/v1/organization` : undefined,
      headers: () => ({ Authorization: `Bearer ${runwaySecret()}`, "X-Runway-Version": "2024-11-06" }),
      parseValue: (body) => parseRunwayOrganization(body).value,
      parseDetails: (body) => parseRunwayOrganization(body).details,
      metricType: "BALANCE",
      unit: "USD",
      optional: true
    }),
    paidAdapter({
      provider: "elevenlabs",
      displayName: "ElevenLabs",
      envKey: "ELEVENLABS_API_KEY",
      url: process.env.ELEVENLABS_API_KEY ? "https://api.elevenlabs.io/v1/user/subscription" : undefined,
      headers: () => ({ "xi-api-key": process.env.ELEVENLABS_API_KEY ?? "" }),
      parseValue: (body) =>
        typeof body?.character_limit === "number" && typeof body?.character_count === "number"
          ? body.character_limit - body.character_count
          : null,
      metricType: "QUOTA",
      unit: "characters",
      optional: true,
      parseDetails: (body) => ({
        characterLimit: typeof body?.character_limit === "number" ? body.character_limit : null,
        characterCount: typeof body?.character_count === "number" ? body.character_count : null,
        nextResetUnix:
          typeof body?.next_character_count_reset_unix === "number"
            ? body.next_character_count_reset_unix
            : null,
        subscriptionStatus: typeof body?.status === "string" ? body.status : null,
        tier: typeof body?.tier === "string" ? body.tier : null
      }),
      balanceUnavailableReason: "ElevenLabs API מספק שימוש ומכסת תווים, אך לא יתרה כספית."
    }),
    {
      provider: "zernio",
      async read() {
        const key = process.env.ZERNIO_API_KEY?.trim();
        const entry = inventoryByProvider.get("zernio");
        if (!key) {
          const optional = !entry?.expectedFromRecentUsage;
          return {
            provider: "zernio",
            displayName: "Zernio",
            metricType: "BILLING_HEALTH" as const,
            value: null,
            healthy: optional,
            source: optional ? "optional_not_configured" : "not_configured",
            sourceRealtime: true,
            operationalStatus: optional ? ("DISABLED" as const) : ("NOT_CONFIGURED" as const),
            details: { configured: false },
            errorCode: optional ? undefined : "not_configured",
            errorMessage: optional ? undefined : "ZERNIO_API_KEY is not configured",
            billingUrl: officialBillingUrl("zernio") ?? undefined
          };
        }
        const result = await fetchZernioBalance();
        const parsed = zernioReadingFromFetch(result);
        return {
          provider: "zernio",
          displayName: "Zernio",
          metricType: parsed.metricType,
          value: parsed.value,
          unit: parsed.unit,
          healthy: parsed.healthy,
          source: "official_api",
          sourceRealtime: true,
          operationalStatus: parsed.operationalStatus,
          details: parsed.details,
          errorCode: parsed.errorCode,
          errorMessage: parsed.errorMessage,
          billingUrl: officialBillingUrl("zernio") ?? undefined
        };
      }
    },
    paidAdapter({
      provider: "creem",
      displayName: "Creem",
      envKey: "CREEM_API_KEY",
      url:
        process.env.CREEM_API_KEY && process.env.CREEM_PRODUCT_PAYG
          ? `${process.env.CREEM_API_KEY.startsWith("creem_test_") ? "https://test-api.creem.io" : "https://api.creem.io"}/v1/products?product_id=${encodeURIComponent(process.env.CREEM_PRODUCT_PAYG)}`
          : undefined,
      headers: () => ({ "x-api-key": process.env.CREEM_API_KEY ?? "" }),
      optional: true,
      balanceUnavailableReason:
        "Creem הוא שירות גבייה ובדיקת תוכן; הבדיקה מאמתת גישה ואינה מחזירה יתרה. עמלות ה-Moderation יורדות מהתשלומים."
    }),
    {
      provider: "postgresql",
      async read() {
        const started = Date.now();
        await prisma.$queryRaw`SELECT 1`;
        return {
          provider: "postgresql",
          displayName: "PostgreSQL",
          metricType: "SERVICE_HEALTH",
          value: null,
          healthy: true,
          source: "sql_probe",
          sourceRealtime: true,
          details: { latencyMs: Date.now() - started }
        };
      }
    },
    {
      provider: "redis",
      async read() {
        const { default: Redis } = await import("ioredis");
        const client = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
          lazyConnect: true,
          connectTimeout: 5_000,
          maxRetriesPerRequest: 0
        });
        const started = Date.now();
        try {
          await client.connect();
          const response = await client.ping();
          return {
            provider: "redis",
            displayName: "Redis",
            metricType: "SERVICE_HEALTH",
            value: null,
            healthy: response === "PONG",
            source: "redis_ping",
            sourceRealtime: true,
            details: { latencyMs: Date.now() - started }
          };
        } finally {
          client.disconnect();
        }
      }
    },
    {
      provider: "api",
      async read() {
        return {
          provider: "api",
          displayName: providerNameHe("api"),
          metricType: "SERVICE_HEALTH",
          value: null,
          healthy: true,
          source: runtime === "api" ? "api_request_self_check" : "worker_monitor_active",
          sourceRealtime: true,
          details: { runtime }
        };
      }
    },
    {
      provider: "worker",
      async read() {
        return {
          provider: "worker",
          displayName: "Worker",
          metricType: "SERVICE_HEALTH",
          value: null,
          healthy: true,
          source: "worker_self_check",
          sourceRealtime: true
        };
      }
    },
    paidAdapter({
      provider: "openai",
      displayName: "OpenAI",
      envKey: "OPENAI_API_KEY",
      url: process.env.OPENAI_API_KEY ? "https://api.openai.com/v1/models" : undefined,
      headers: () => ({ Authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ""}` }),
      optional: true,
      balanceUnavailableReason: "OpenAI אינה מספקת יתרת חיוב בנקודת בדיקת המודלים."
    }),
    paidAdapter({
      provider: "anthropic",
      displayName: "Anthropic Claude",
      envKey: "ANTHROPIC_API_KEY",
      optional: true,
      balanceUnavailableReason: "Anthropic אינה מספקת יתרה דרך API ציבורי לקריאה בלבד."
    }),
    paidAdapter({
      provider: "xai",
      displayName: "xAI Grok",
      envKey: "XAI_API_KEY",
      url: process.env.XAI_API_KEY ? "https://api.x.ai/v1/models" : undefined,
      headers: () => ({ Authorization: `Bearer ${process.env.XAI_API_KEY ?? ""}` }),
      optional: true,
      balanceUnavailableReason: "xAI אינה מספקת יתרת חיוב בנקודת בדיקת המודלים."
    }),
    paidAdapter({
      provider: "shotstack",
      displayName: "Shotstack",
      envKey: "SHOTSTACK_API_KEY",
      optional: true,
      balanceUnavailableReason: "לא קיימת בדיקת יתרה יציבה ללא יצירת עבודת רינדור."
    }),
    paidAdapter({
      provider: "pexels",
      displayName: "Pexels",
      envKey: "PEXELS_API_KEY",
      url: process.env.PEXELS_API_KEY ? "https://api.pexels.com/v1/curated?per_page=1" : undefined,
      headers: () => ({ Authorization: process.env.PEXELS_API_KEY ?? "" }),
      optional: true,
      balanceUnavailableReason: "Pexels מספקת מכסת API, אך לא יתרת ארנק בנקודת הבדיקה."
    }),
    paidAdapter({
      provider: "freesound",
      displayName: "Freesound",
      envKey: process.env.FREESOUND_API_KEY ? "FREESOUND_API_KEY" : "FREESOUND_CLIENT_SECRET",
      optional: true,
      balanceUnavailableReason: "Freesound אינו מספק יתרת חיוב דרך API הניטור."
    })
  ];
  return adapters.filter((adapter) => {
    const entry = inventoryByProvider.get(adapter.provider);
    return (
      entry?.category === "PAID_PROVIDER" ||
      (entry?.category === "SYSTEM_INFRASTRUCTURE" &&
        !(runtime === "worker" && adapter.provider === "api") &&
        !(runtime === "api" && adapter.provider === "worker"))
    );
  });
}

export async function pollProviderMonitors(
  adapters?: ProviderMonitorAdapter[],
  runtime: "api" | "worker" = "worker"
) {
  const selectedAdapters = adapters ?? (await createDefaultMonitorAdapters(runtime));
  return Promise.all(
    selectedAdapters.map(async (adapter) => {
      try {
        return await persistProviderReading(await adapter.read());
      } catch (error) {
        await recordProviderFailure({
          provider: adapter.provider,
          code: "monitor_failed",
          message: error instanceof Error ? error.message : "Provider monitor failed",
          sourceEvent: "poll"
        });
        return null;
      }
    })
  );
}

/**
 * Time of the newest runtime billing failure (402 / "credits depleted") for a provider that
 * nothing has since proven fixed, or null. Proof is a healthy reading that reports a positive
 * value (balance APIs, or the Gemini billing probe) or, for Gemini, a stage that finished.
 */
export async function unrecoveredBillingFailureAt(provider: string, windowMs: number): Promise<Date | null> {
  const since = new Date(Date.now() - windowMs);
  const failure = await prisma.providerSnapshot.findFirst({
    where: {
      monitor: { provider },
      source: "runtime_event",
      errorCode: "billing_failure",
      checkedAt: { gte: since }
    },
    orderBy: { checkedAt: "desc" },
    select: { checkedAt: true }
  });
  if (!failure) return null;
  const recovered = await prisma.providerSnapshot.findFirst({
    where: {
      monitor: { provider },
      source: { not: "runtime_event" },
      healthy: true,
      value: { gt: 0 },
      checkedAt: { gt: failure.checkedAt }
    },
    select: { id: true }
  });
  if (recovered) return null;
  if (provider === "gemini") {
    // Brief, script and audio all call Gemini; any of them finishing proves the account pays again.
    const finished = await prisma.stageExecution.findFirst({
      where: {
        status: "COMPLETED",
        stage: { in: ["brief", "script", "audio"] },
        completedAt: { gt: failure.checkedAt }
      },
      select: { id: true }
    });
    if (finished) return null;
  }
  return failure.checkedAt;
}

/**
 * While Gemini has an unrecovered billing failure from the last day, send one tiny request
 * (a few tokens, well under a thousandth of a cent) to learn whether credit is back. Success
 * records a healthy reading that lifts the create-video block; another 402 keeps it in place.
 */
export async function probeGeminiBillingIfBlocked(): Promise<"skipped" | "recovered" | "still_blocked" | "error"> {
  const key = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_AI_API_KEY ?? process.env.GOOGLE_API_KEY ?? "";
  if (!key || process.env.GEMINI_BILLING_PROBE === "0") return "skipped";
  const blockedAt = await unrecoveredBillingFailureAt("gemini", 24 * 3_600_000).catch(() => null);
  if (!blockedAt) return "skipped";
  const { geminiBaseUrl, geminiModels } = await import("../gemini/common.js");
  const model = process.env.GEMINI_BILLING_PROBE_MODEL?.trim() || geminiModels().text;
  const url = `${geminiBaseUrl()}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: "ok" }] }],
        generationConfig: { maxOutputTokens: 1, temperature: 0 }
      }),
      signal: controller.signal
    });
    const text = await response.text().catch(() => "");
    if (response.ok) {
      await persistProviderReading({
        provider: "gemini",
        displayName: "Gemini / Omni / Veo",
        metricType: "SERVICE_HEALTH",
        value: 1,
        healthy: true,
        source: "billing_probe",
        sourceRealtime: true,
        details: { model, probe: "generateContent", blockedSince: blockedAt.toISOString() },
        sourceEvent: "billing_probe"
      });
      return "recovered";
    }
    const lower = text.toLowerCase();
    const billing =
      response.status === 402 ||
      /prepayment|credits are depleted|billing|insufficient/.test(lower);
    if (billing) {
      await recordProviderFailure({
        provider: "gemini",
        code: "billing_failure",
        message: `${response.status} ${text.slice(0, 600)}`,
        sourceEvent: "billing_probe"
      });
      return "still_blocked";
    }
    return "error";
  } catch {
    return "error";
  } finally {
    clearTimeout(timer);
  }
}
