import { isBudgetMode, planSceneLayout, storySecondsForBrief } from "./budget.js";
import {
  lyriaSongUsd,
  priceGeminiImage,
  priceGeminiMusic,
  priceGeminiText,
  priceGeminiTts
} from "./costLedger.js";
import {
  defaultRenderProfileId,
  getRenderProfile,
  profileVideoPerSecondUsd,
  usesBeatLayoutProvider,
  usesLipSyncVideoProvider,
  type RenderProfileId
} from "./renderProfiles.js";
import { monitorProviderForProfile, STANDARD_VIDEO_SECONDS } from "./serviceCapacity.js";

export type StandardVideoVendor = "heygen" | "fal" | "runway" | "gemini";

export type StandardVideoActivity = "video" | "image" | "script" | "tts" | "music";

export type StandardVideoOperationUnit =
  | "video_seconds"
  | "images"
  | "text_calls"
  | "tts_calls"
  | "music_clips";

export interface StandardVideoQuoteLine {
  provider: StandardVideoVendor;
  activity: StandardVideoActivity;
  operations: number;
  operationUnit: StandardVideoOperationUnit;
  usd: number;
}

export interface StandardVideoQuote {
  /** Customer-facing length. The end card is part of this and is not a vendor clip. */
  videoSeconds: number;
  /** Seconds actually sent to the video vendor. */
  billedVideoSeconds: number;
  sceneCount: number;
  renderProfileId: RenderProfileId;
  profileLabel: string;
  profileLabelHe: string;
  videoProvider: StandardVideoVendor;
  /** Ledger fallback per call. Measured token bills can differ once a run records usage. */
  pricing: "ledger_constants";
  lines: StandardVideoQuoteLine[];
  totalUsd: number;
  usdByProvider: Partial<Record<StandardVideoVendor, number>>;
}

export interface StandardVideoQuoteInput {
  renderProfileId?: RenderProfileId;
  /** When omitted, follows STUDIO_BUDGET_MODE the same way a new run does. */
  budgetMode?: boolean;
  /** Active admin music model. Lyria clip vs song changes the music line. */
  musicModel?: string | null;
  /** HeyGen's per-second rate depends on the promo window. */
  now?: Date;
}

/**
 * What one 30-second customer video costs on the active render profile.
 * Scene count and billed seconds come from the same layout the script uses.
 * Beat profiles (HeyGen, fal, Runway) generate one still per beat; other full-mode
 * profiles also generate a first and last frame. Prices are the ledger constants.
 */
export function quoteStandardVideo(input: StandardVideoQuoteInput = {}): StandardVideoQuote {
  const profile = getRenderProfile(input.renderProfileId ?? defaultRenderProfileId());
  const budget = input.budgetMode ?? isBudgetMode(null);
  const storySeconds = storySecondsForBrief(STANDARD_VIDEO_SECONDS);
  const layout = planSceneLayout(storySeconds, budget, { renderProfileId: profile.id });
  const videoProvider = asVideoVendor(monitorProviderForProfile(profile));
  const perSecond = profileVideoPerSecondUsd(profile);
  const lines: StandardVideoQuoteLine[] = [];

  if (layout.totalVideoSeconds > 0 && perSecond > 0) {
    lines.push({
      provider: videoProvider,
      activity: "video",
      operations: layout.totalVideoSeconds,
      operationUnit: "video_seconds",
      usd: money(layout.totalVideoSeconds * perSecond)
    });
  }

  const extraFrames = !budget && profile.strategy !== "extend" && !usesBeatLayoutProvider(profile);
  const imageCalls = extraFrames ? layout.sceneCount * 3 : layout.sceneCount;
  if (imageCalls > 0) {
    lines.push({
      provider: "gemini",
      activity: "image",
      operations: imageCalls,
      operationUnit: "images",
      usd: money(imageCalls * priceGeminiImage().usd)
    });
  }

  // Brief and script are each one Gemini text call.
  const textUsd = priceGeminiText().usd;
  lines.push({
    provider: "gemini",
    activity: "script",
    operations: 2,
    operationUnit: "text_calls",
    usd: money(2 * textUsd)
  });

  // One spoken line per beat. Lip-sync profiles still synthesize that line.
  if (layout.sceneCount > 0) {
    lines.push({
      provider: "gemini",
      activity: "tts",
      operations: layout.sceneCount,
      operationUnit: "tts_calls",
      usd: money(layout.sceneCount * priceGeminiTts().usd)
    });
  }

  // Budget mode and lip-sync drop the music bed. Otherwise one Lyria clip, or the per-second music price.
  if (!budget && !usesLipSyncVideoProvider(profile)) {
    const named = lyriaSongUsd(input.musicModel ?? undefined);
    const musicUsd = named ?? priceGeminiMusic(layout.totalVideoSeconds).usd;
    lines.push({
      provider: "gemini",
      activity: "music",
      operations: 1,
      operationUnit: "music_clips",
      usd: money(musicUsd)
    });
  }

  const usdByProvider: Partial<Record<StandardVideoVendor, number>> = {};
  for (const line of lines) {
    usdByProvider[line.provider] = money((usdByProvider[line.provider] ?? 0) + line.usd);
  }

  return {
    videoSeconds: STANDARD_VIDEO_SECONDS,
    billedVideoSeconds: layout.totalVideoSeconds,
    sceneCount: layout.sceneCount,
    renderProfileId: profile.id,
    profileLabel: profile.label,
    profileLabelHe: profile.labelHe,
    videoProvider,
    pricing: "ledger_constants",
    lines,
    totalUsd: money(lines.reduce((sum, line) => sum + line.usd, 0)),
    usdByProvider
  };
}

export function quoteShareUsd(quote: StandardVideoQuote, provider: string): number {
  if (provider === "heygen" || provider === "fal" || provider === "runway" || provider === "gemini") {
    return quote.usdByProvider[provider] ?? 0;
  }
  return 0;
}

function asVideoVendor(provider: string): StandardVideoVendor {
  if (provider === "heygen" || provider === "fal" || provider === "runway") return provider;
  return "gemini";
}

function money(value: number): number {
  return Math.round(value * 10000) / 10000;
}
