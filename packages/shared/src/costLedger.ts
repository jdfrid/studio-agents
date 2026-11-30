import type { StageName } from "./enums.js";
import { DEFAULT_USD_TO_ILS, veoGenerateAudio, veoPerSecondUsd } from "./budget.js";
import type { CostPricingSource, GeminiUsageMetadata } from "./geminiPricing.js";
import { priceFromUsageMetadata } from "./geminiPricing.js";
import type { RenderProfileId } from "./renderProfiles.js";
import {
  getRenderProfile,
  profileVideoPerSecondUsd,
  videoProviderShortLabel,
  videoProviderShortLabelForLocale
} from "./renderProfiles.js";
import type { Locale } from "./localization.js";

export type { CostPricingSource } from "./geminiPricing.js";

export type CostActivityType =
  | "veo_video"
  | "gemini_tts"
  | "gemini_image"
  | "gemini_text"
  | "gemini_music"
  | "gcs_upload"
  | "gcs_storage";

export type CostChargedStatus = "yes" | "no" | "unknown";

export type CostBilledUnit =
  | "veo_seconds"
  | "image_call"
  | "text_call"
  | "tts_call"
  | "music_seconds"
  | "tokens"
  | "bytes";

export interface CostEventInput {
  tenantId: string;
  runId: string;
  stageExecutionId?: string | null;
  attempt?: number;
  stage: StageName;
  activityType: CostActivityType;
  sceneId?: string | null;
  model?: string | null;
  startedAt?: Date;
  durationMs?: number | null;
  billedUnits: number;
  unit: CostBilledUnit;
  charged?: CostChargedStatus;
  metadata?: Record<string, unknown>;
}

export interface CostEventView extends CostEventInput {
  id: string;
  costUsd: number;
  costNis: number;
  charged: CostChargedStatus;
  startedAt: Date;
}

export interface CostEventSummary {
  totalNis: number;
  totalUsd: number;
  byActivity: Record<CostActivityType, { nis: number; usd: number; count: number }>;
  byStage: Partial<Record<StageName, { nis: number; usd: number; count: number }>>;
  byAttempt: Record<number, { nis: number; usd: number; count: number }>;
}

/** Published 1K image when the response did not include image-token counts. */
const GEMINI_IMAGE_USD = 0.067;
const LYRIA_CLIP_USD = 0.04;
const LYRIA_SONG_USD = 0.08;
const GEMINI_TEXT_CALL_USD = 0.002;
const GEMINI_TTS_CALL_USD = 0.015;
const GEMINI_MUSIC_PER_SECOND_USD = 0.01;
/** GCS Standard storage ~$0.02/GB/month prorated to one day for ledger line. */
const GCS_STORAGE_USD_PER_GB_DAY = 0.02 / 30;
const GCS_UPLOAD_USD_PER_GB = 0.0;

export function usdToNis(usd: number, rate = DEFAULT_USD_TO_ILS): number {
  return usd * rate;
}

export function priceVeoScene(
  model: string,
  durationSeconds: number,
  generateAudio = veoGenerateAudio()
): { usd: number; billedUnits: number; unit: CostBilledUnit } {
  const perSecond = videoPerSecondUsd(model, generateAudio);
  return {
    usd: durationSeconds * perSecond,
    billedUnits: durationSeconds,
    unit: "veo_seconds"
  };
}

/** USD per second for ledger estimates (Veo or Kling/fal). */
export function videoPerSecondUsd(model: string, generateAudio = veoGenerateAudio()): number {
  const m = model.toLowerCase();
  if (m.includes("grok_imagine")) {
    return profileVideoPerSecondUsd(getRenderProfile("runway-grok-lite"));
  }
  if (m.includes("ai-avatar") || m.includes("kling-avatar")) {
    return profileVideoPerSecondUsd(getRenderProfile("kling-avatar-i2v"));
  }
  if (m.includes("kling") || m.includes("fal-ai/kling")) {
    return profileVideoPerSecondUsd(getRenderProfile("kling-i2v"));
  }
  if (m.includes("wan/")) {
    return profileVideoPerSecondUsd(getRenderProfile("wan-i2v"));
  }
  if (m.includes("hailuo") || m.includes("minimax")) {
    return profileVideoPerSecondUsd(getRenderProfile("hailuo-i2v"));
  }
  if (m.includes("seedance-2.0/mini") || m.includes("seedance-mini")) {
    return profileVideoPerSecondUsd(getRenderProfile("seedance-mini-i2v"));
  }
  if (m.includes("seedance-2.0/fast") || m.includes("seedance-fast")) {
    return profileVideoPerSecondUsd(getRenderProfile("seedance-fast-i2v"));
  }
  if (m.includes("seedance")) {
    return profileVideoPerSecondUsd(getRenderProfile("seedance-i2v"));
  }
  if (m.includes("luma") || m.includes("ray/v3")) {
    return profileVideoPerSecondUsd(getRenderProfile("luma-ray-i2v"));
  }
  if (m.includes("heygen-video")) {
    return profileVideoPerSecondUsd(getRenderProfile("heygen-video"));
  }
  if (m.includes("heygen")) {
    return profileVideoPerSecondUsd(getRenderProfile("heygen-i2v"));
  }
  return veoPerSecondUsd(model, generateAudio);
}

export function priceGeminiImage(): { usd: number; billedUnits: number; unit: CostBilledUnit } {
  return { usd: GEMINI_IMAGE_USD, billedUnits: 1, unit: "image_call" };
}

export function priceGeminiText(_charCount = 0): { usd: number; billedUnits: number; unit: CostBilledUnit } {
  return { usd: GEMINI_TEXT_CALL_USD, billedUnits: 1, unit: "text_call" };
}

export function priceGeminiTts(_charCount = 0): { usd: number; billedUnits: number; unit: CostBilledUnit } {
  return { usd: GEMINI_TTS_CALL_USD, billedUnits: 1, unit: "tts_call" };
}

export function priceGeminiMusic(durationSeconds: number): {
  usd: number;
  billedUnits: number;
  unit: CostBilledUnit;
} {
  const seconds = Math.max(1, durationSeconds);
  return { usd: seconds * GEMINI_MUSIC_PER_SECOND_USD, billedUnits: seconds, unit: "music_seconds" };
}

export function priceGcsUpload(bytes: number): { usd: number; billedUnits: number; unit: CostBilledUnit } {
  const gb = bytes / (1024 * 1024 * 1024);
  return { usd: gb * GCS_UPLOAD_USD_PER_GB, billedUnits: bytes, unit: "bytes" };
}

export function lyriaSongUsd(model: string | undefined): number | null {
  const name = model?.toLowerCase() ?? "";
  if (!name.includes("lyria")) return null;
  return name.includes("clip") ? LYRIA_CLIP_USD : LYRIA_SONG_USD;
}

function priceGcsStorageDaily(bytes: number): {
  usd: number;
  billedUnits: number;
  unit: CostBilledUnit;
} {
  const gb = bytes / (1024 * 1024 * 1024);
  return { usd: gb * GCS_STORAGE_USD_PER_GB_DAY, billedUnits: bytes, unit: "bytes" };
}

export function computeCostAmounts(
  activityType: CostActivityType,
  billedUnits: number,
  options: {
    model?: string;
    generateAudio?: boolean;
    charged?: CostChargedStatus;
    usdRate?: number;
    usageMetadata?: GeminiUsageMetadata | null;
    pricingSource?: CostPricingSource;
  } = {}
): { costUsd: number; costNis: number; charged: CostChargedStatus } {
  const charged = options.charged ?? "yes";
  if (charged === "no") {
    return { costUsd: 0, costNis: 0, charged };
  }

  const rate = options.usdRate ?? DEFAULT_USD_TO_ILS;
  const lyriaUsd = lyriaSongUsd(options.model);
  if (activityType === "gemini_music" && lyriaUsd !== null) {
    return { costUsd: lyriaUsd, costNis: usdToNis(lyriaUsd, rate), charged };
  }

  if (
    options.usageMetadata &&
    options.model &&
    (options.pricingSource === "usage_metadata" || options.pricingSource === undefined)
  ) {
    const { usd } = priceFromUsageMetadata(options.model, options.usageMetadata);
    return { costUsd: usd, costNis: usdToNis(usd, rate), charged };
  }

  let usd = 0;
  switch (activityType) {
    case "veo_video":
      usd = priceVeoScene(
        options.model ?? "veo-3.1-fast-generate-preview",
        billedUnits,
        options.generateAudio
      ).usd;
      break;
    case "gemini_image":
      usd = priceGeminiImage().usd;
      break;
    case "gemini_text":
      usd = priceGeminiText(billedUnits).usd;
      break;
    case "gemini_tts":
      usd = priceGeminiTts(billedUnits).usd;
      break;
    case "gemini_music":
      usd = priceGeminiMusic(billedUnits).usd;
      break;
    case "gcs_upload":
      usd = priceGcsUpload(billedUnits).usd;
      break;
    case "gcs_storage":
      usd = priceGcsStorageDaily(billedUnits).usd;
      break;
  }

  return { costUsd: usd, costNis: usdToNis(usd, rate), charged };
}

export function activityTypeLabel(
  type: CostActivityType,
  renderProfileId?: RenderProfileId | null,
  locale: Locale = "he"
): string {
  switch (type) {
    case "veo_video":
      if (renderProfileId) {
        try {
          const profile = getRenderProfile(renderProfileId);
          if (locale === "en") return `${videoProviderShortLabelForLocale(profile, "en")} video`;
          if (profile.provider === "omni") return "Gemini Omni וידאו";
          if (profile.provider === "kling") return "Kling וידאו";
          if (profile.provider === "heygen") return "HeyGen וידאו";
          if (profile.provider === "fal" || profile.provider === "runway") return `${videoProviderShortLabel(profile)} וידאו`;
        } catch {
          /* ignore invalid profile id */
        }
      }
      return locale === "en" ? "Veo video" : "Veo וידאו";
    case "gemini_tts":
      return "Gemini TTS";
    case "gemini_image":
      return locale === "en" ? "Gemini image" : "Gemini תמונה";
    case "gemini_text":
      return "Gemini text";
    case "gemini_music":
      return locale === "en" ? "Gemini music" : "Gemini מוזיקה";
    case "gcs_upload":
      return locale === "en" ? "GCS upload" : "GCS העלאה";
    case "gcs_storage":
      return locale === "en" ? "GCS storage (daily)" : "GCS אחסון (יומי)";
  }
}

export function summarizeRunCosts(events: CostEventView[], usdRate = DEFAULT_USD_TO_ILS): CostEventSummary {
  const byActivity = {} as CostEventSummary["byActivity"];
  const byStage: CostEventSummary["byStage"] = {};
  const byAttempt: CostEventSummary["byAttempt"] = {};
  let totalNis = 0;
  let totalUsd = 0;

  for (const event of events) {
    totalNis += event.costNis;
    totalUsd += event.costUsd;

    const act = byActivity[event.activityType] ?? { nis: 0, usd: 0, count: 0 };
    act.nis += event.costNis;
    act.usd += event.costUsd;
    act.count += 1;
    byActivity[event.activityType] = act;

    const st = byStage[event.stage] ?? { nis: 0, usd: 0, count: 0 };
    st.nis += event.costNis;
    st.usd += event.costUsd;
    st.count += 1;
    byStage[event.stage] = st;

    const att = event.attempt ?? 1;
    const at = byAttempt[att] ?? { nis: 0, usd: 0, count: 0 };
    at.nis += event.costNis;
    at.usd += event.costUsd;
    at.count += 1;
    byAttempt[att] = at;
  }

  void usdRate;
  return { totalNis, totalUsd, byActivity, byStage, byAttempt };
}

export function veoNotChargedFromError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.toLowerCase().includes("not been charged") || message.toLowerCase().includes("not charged");
}
