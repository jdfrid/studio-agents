import { z } from "zod";
import { CreativeOptionsSchema } from "../creativeOptions.js";
import { AspectRatioSchema } from "../enums.js";
import { RenderProfileIdSchema } from "../renderProfiles.js";
import { TASK_MAX_DURATION_SECONDS } from "./platform.js";

export const BriefBrandingInputSchema = z
  .object({
    businessName: z.string().trim().max(120).optional(),
    slogan: z.string().trim().max(200).optional(),
    /** Public website / CTA link shown on the end card. */
    websiteUrl: z.string().trim().max(300).optional(),
    primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    secondaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional()
  })
  .strict();
export type BriefBrandingInput = z.infer<typeof BriefBrandingInputSchema>;

export const BriefBrandingOutputSchema = z
  .object({
    businessName: z.string().trim().max(120).optional(),
    slogan: z.string().trim().max(200).optional(),
    websiteUrl: z.string().trim().max(300).optional(),
    primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    secondaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    logo: z
      .object({
        name: z.string(),
        gcsPath: z.string(),
        mimeType: z.string()
      })
      .nullable()
      .optional(),
    /** Effective placement for end-card branding (always/open_and_end treated as end_only for now). */
    logoPlacement: z.enum(["none", "always", "end_only", "open_and_end"]).optional()
  })
  .strict();
export type BriefBrandingOutput = z.infer<typeof BriefBrandingOutputSchema>;

/** Free-form user input that kicks off a run. */
export const BriefInputSchema = z.object({
  title: z.string().min(2).max(200),
  sourceText: z.string().min(1).max(20_000),
  /** Do / don't creative instructions from the user (kept separate from the story description). */
  instructions: z.string().max(8_000).optional(),
  targetAudience: z.string().max(500).optional(),
  style: z.string().max(500).optional(),
  durationSeconds: z.number().int().min(5).max(TASK_MAX_DURATION_SECONDS).default(30),
  aspectRatio: AspectRatioSchema.default("9:16"),
  language: z.string().min(2).max(10).default("en"),
  referenceLinks: z.array(z.string().url()).max(20).default([]),
  attachments: z
    .array(
      z.object({
        name: z.string(),
        mimeType: z.string(),
        /** Either a GCS path uploaded prior, or a data URL for inline ingestion. */
        gcsPath: z.string().optional(),
        dataUrl: z.string().optional(),
        kind: z.enum(["image", "video", "audio", "text", "other"]).default("other"),
        /**
         * anchor = global cast/look reference;
         * scene = override one scene only;
         * voice_clone = narration voice sample;
         * insert_clip = short external video spliced into the final cut;
         * reference_video = inspiration analyzed for style, pacing and structure, never spliced;
         * product = locked product / B-roll still used as I2V plate;
         * logo = business branding logo for end card / preview
         */
        role: z
          .enum(["anchor", "scene", "voice_clone", "insert_clip", "reference_video", "logo", "product"])
          .default("anchor"),
        sceneIndex: z.number().int().min(0).optional(),
        /** Absolute second in the finished film where insert_clip begins (before end card). */
        insertAtSeconds: z.number().min(0).max(180).optional(),
        /** clip = keep original insert audio; narration = mute insert (keep studio voice around it). */
        audioSource: z.enum(["clip", "narration"]).optional()
      })
    )
    .max(20)
    .default([]),
  /** Fewer scenes, 4s Veo buckets, reference-only assets, TTS without Lyria. */
  budgetMode: z.boolean().default(false),
  /** Video render profile (provider + strategy). Falls back to RENDER_PROFILE env. */
  renderProfile: RenderProfileIdSchema.optional(),
  /** Pipeline approval: manual stops at each gate; auto runs all; auto_until_render pauses after script (proposal review). */
  approvalMode: z.enum(["manual", "auto", "auto_until_render"]).default("auto"),
  /** Optional advanced creative controls from the user form. */
  creative: CreativeOptionsSchema.optional(),
  /** Localized catalog snapshot preserves custom/admin-managed selections for historical runs and prompts. */
  creativeCatalogSnapshot: z
    .array(
      z.object({
        fieldKey: z.string().max(100),
        fieldLabel: z.string().max(200),
        optionCode: z.string().max(120).optional(),
        optionLabel: z.string().max(200).optional(),
        value: z.union([z.string().max(500), z.number()])
      })
    )
    .max(100)
    .optional(),
  /** Optional business branding (name + slogan; logo via attachments role=logo). */
  branding: BriefBrandingInputSchema.optional(),
  /** Saved tenant brand template used to hydrate branding and constraints. */
  brandTemplateId: z.string().min(1).max(40).optional()
});
export type BriefInput = z.infer<typeof BriefInputSchema>;

/** Structured requirements emitted by the Brief agent for downstream stages. */
export const BriefOutputSchema = z.object({
  title: z.string(),
  summary: z.string(),
  targetAudience: z.string(),
  toneOfVoice: z.string(),
  style: z.string(),
  durationSeconds: z.number().int().min(5).max(TASK_MAX_DURATION_SECONDS),
  aspectRatio: AspectRatioSchema,
  language: z.string(),
  /** Echo of user do/don't instructions for downstream stages. */
  instructions: z.string().max(8_000).optional(),
  brandConstraints: z.array(z.string()).default([]),
  visualDirection: z.string(),
  musicDirection: z.string(),
  callToAction: z.string().optional(),
  budgetMode: z.boolean().default(false),
  renderProfile: RenderProfileIdSchema,
  references: z
    .array(
      z.object({
        kind: z.enum(["link", "image", "video", "audio", "text", "other"]),
        ref: z.string(),
        note: z.string().optional()
      })
    )
    .default([]),
  /** User-uploaded look references (global anchor and optional per-scene overrides). */
  visualAnchors: z
    .array(
      z.object({
        name: z.string(),
        gcsPath: z.string(),
        mimeType: z.string(),
        role: z.enum(["anchor", "scene", "product", "faces_bank"]).default("anchor"),
        sceneId: z.string().optional()
      })
    )
    .default([]),
  /** Optional uploaded voice sample for ElevenLabs instant voice cloning. */
  voiceCloneSample: z
    .object({
      name: z.string(),
      gcsPath: z.string(),
      mimeType: z.string()
    })
    .nullable()
    .optional(),
  /** Optional short external clip spliced into the final film. */
  videoInsert: z
    .object({
      name: z.string(),
      gcsPath: z.string(),
      mimeType: z.string(),
      insertAtSeconds: z.number().min(0).max(180),
      audioSource: z.enum(["clip", "narration"])
    })
    .nullable()
    .optional(),
  /** Creative observations extracted from an inspiration video; the source is never inserted into the output. */
  referenceVideoAnalysis: z
    .object({
      summary: z.string(),
      visualStyle: z.string(),
      colorPalette: z.string(),
      shotRhythm: z.string(),
      cameraLanguage: z.string(),
      captionStyle: z.string(),
      storyStructure: z.string(),
      reusableDirections: z.array(z.string()).default([])
    })
    .nullable()
    .optional(),
  /** Business branding for end card and UI preview. */
  branding: BriefBrandingOutputSchema.nullable().optional(),
  /** Gemini TTS prebuilt voice chosen from creative voice gender. */
  ttsVoiceName: z.string().max(40).nullable().optional(),
  /** Echo of user creative controls for package/render flags. */
  creative: CreativeOptionsSchema.optional(),
  /** Faces chosen from the system faces bank for this run (empty when unused). */
  selectedFaces: z
    .array(
      z.object({
        id: z.string(),
        labelHe: z.string(),
        labelEn: z.string(),
        ageGroup: z.string(),
        gender: z.string(),
        ethnicity: z.string(),
        religion: z.string(),
        style: z.string(),
        reason: z.string()
      })
    )
    .default([])
});
export type BriefOutput = z.infer<typeof BriefOutputSchema>;
