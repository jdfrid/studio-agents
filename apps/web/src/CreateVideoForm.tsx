import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiGet, apiHref, apiPost } from "./api.js";
import { useAuth } from "./AuthContext.js";
import { useCreativeCatalog } from "./creativeCatalog.js";
import { creativePayloadForRequest } from "./creativePayload.js";
import { localeFor } from "./i18n/index.js";
import type { ProjectRunView } from "./types.js";
import { BrandTemplatePanel } from "./BrandTemplatePanel.js";
import { storageGet, storageRemove, storageSet } from "./brand/storage.js";
import { takePendingBrief } from "./pendingBrief.js";
import { trackEvent } from "./analytics.js";
import { CameraCaptureButton, useIsMobileDevice } from "./CameraCaptureButton.js";
import { VoicePicker } from "./VoicePreview.js";
import { LOGO_FIELD_KEYS, LogoPlacementFields } from "./LogoPlacementFields.js";
import { CampaignPreview } from "./brand/CampaignPreview.js";
import {
  readStoredContentLanguage,
  storeContentLanguage,
  suggestGoalFromPrompt,
  suggestTitleFromPrompt
} from "./suggestBrief.js";
import {
  CREATIVE_FIELD_SECTIONS,
  FILM_STYLE_CATEGORIES,
  filmStylesInCategory,
  durationOptionsFor,
  clampVideoDurationSeconds,
  aspectRatioFromCreative,
  contrastTextHex,
  languageCodeFromCreative,
  normalizeHexColor,
  remixFormFromBrief,
  remixHasAdvancedCreative,
  type ApprovalMode,
  type FilmStyleCategoryId,
  type BrandTemplateView,
  type BriefOutput,
  type CreativeOptions,
  type Locale,
  type RemixKeptAttachment,
  CREDIT_LIP_SYNC_SURCHARGE,
  CREDIT_NEW_VIDEO,
  creditCostForVideo,
  isRenderProfileId,
  renderProfileLabel
} from "@studio/shared";

type FacesBankFace = {
  id: string;
  ageGroup: string;
  gender: string;
  ethnicity: string;
  religion: string;
  style: string;
  tags: string[];
  labelHe: string;
  labelEn: string;
  imageUrl: string;
};

const VIDEO_GOALS = ["product", "service", "brand", "social", "explainer", "event", "other"] as const;
const DESIRED_ACTIONS = ["buy", "visit_site", "submit_details", "contact", "learn", "remember_brand", "none"] as const;
const MOOD_OPTIONS = ["professional", "luxury", "emotional", "energetic", "modern", "dramatic", "calm", "other"] as const;
const LEGACY_GOALS: Record<string, (typeof VIDEO_GOALS)[number]> = {
  "פרסום מוצר": "product", "פרסום שירות": "service", "תדמית עסקית": "brand", "רשתות חברתיות": "social",
  "הסבר או הדרכה": "explainer", "הזמנה לאירוע": "event", "אחר": "other"
};
const LEGACY_ACTIONS: Record<string, (typeof DESIRED_ACTIONS)[number]> = {
  "לקנות": "buy", "להיכנס לאתר": "visit_site", "להשאיר פרטים": "submit_details", "ליצור קשר": "contact",
  "ללמוד ולהבין": "learn", "לזכור את המותג": "remember_brand", "ללא פעולה מוגדרת": "none"
};
const LEGACY_MOODS: Record<string, (typeof MOOD_OPTIONS)[number]> = {
  "מקצועי ואמין": "professional", "יוקרתי": "luxury", "מרגש": "emotional", "צעיר ואנרגטי": "energetic",
  "נקי ומודרני": "modern", "דרמטי": "dramatic", "רגוע": "calm", "אחר": "other"
};
const CONTENT_LANGUAGES = [
  ["en", "English"],
  ["he", "Hebrew"],
  ["ar", "Arabic"],
  ["ru", "Russian"],
  ["fr", "French"],
  ["es", "Spanish"],
  ["yi", "Yiddish"]
] as const;

export function CreateVideoForm({
  onCreated,
  onCancel,
  onNeedCredits,
  sourceRunId
}: {
  onCreated: (run: ProjectRunView) => void;
  onCancel: () => void;
  onNeedCredits: () => void;
  sourceRunId?: string | null;
}) {
  const { t, i18n } = useTranslation("createVideo");
  const uiLocale: Locale = localeFor(i18n.resolvedLanguage);
  const catalog = useCreativeCatalog(uiLocale);
  const { user } = useAuth();
  const isMobile = useIsMobileDevice();
  const freeLeft = user?.freeVideosRemaining ?? 0;
  const durationOptions = durationOptionsFor();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [instructions, setInstructions] = useState("");
  const [exclusions, setExclusions] = useState("");
  const [videoGoal, setVideoGoal] = useState("");
  const [desiredAction, setDesiredAction] = useState("");
  const [targetAudience, setTargetAudience] = useState("");
  const [moods, setMoods] = useState<string[]>([]);
  const [filmStyleCategory, setFilmStyleCategory] = useState<FilmStyleCategoryId | "all">("all");
  const [platform, setPlatform] = useState("instagram_reels");
  const [narrationMode, setNarrationMode] = useState("voiceover");
  const [musicMode, setMusicMode] = useState("auto");
  const [durationSeconds, setDurationSeconds] = useState(30);
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>("auto_until_render");
  const [visualFiles, setVisualFiles] = useState<File[]>([]);
  const [productFiles, setProductFiles] = useState<File[]>([]);
  const [voiceFile, setVoiceFile] = useState<File | null>(null);
  const [voiceConsent, setVoiceConsent] = useState(false);
  const [referenceVideoFile, setReferenceVideoFile] = useState<File | null>(null);
  const [insertFile, setInsertFile] = useState<File | null>(null);
  const [insertAtSeconds, setInsertAtSeconds] = useState(8);
  const [insertAudioSource, setInsertAudioSource] = useState<"clip" | "narration">("clip");
  const [businessName, setBusinessName] = useState("");
  const [slogan, setSlogan] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [primaryColor, setPrimaryColor] = useState("");
  const [secondaryColor, setSecondaryColor] = useState("");
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [brandTemplateId, setBrandTemplateId] = useState("");
  const [templateLogoUrl, setTemplateLogoUrl] = useState<string | null>(null);
  const [brandingOpen, setBrandingOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [showExclusions, setShowExclusions] = useState(false);
  const [titleTouched, setTitleTouched] = useState(false);
  const [goalTouched, setGoalTouched] = useState(false);
  const [adjustmentsOpen, setAdjustmentsOpen] = useState(false);
  const [lockedCreativeKeys, setLockedCreativeKeys] = useState<string[]>([]);
  const [prefilledFromLanding, setPrefilledFromLanding] = useState(false);
  const [draftStatus, setDraftStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [draftSavedAt, setDraftSavedAt] = useState<Date | null>(null);
  const [creative, setCreative] = useState<CreativeOptions>(() => ({
    karaokeCaptions: "on",
    preferHeygenDub: "off",
    language: readStoredContentLanguage(uiLocale === "he" ? "he" : "en")
  }));
  const [catalogSelections, setCatalogSelections] = useState<Record<string, string | number>>({});
  const [keptAttachments, setKeptAttachments] = useState<RemixKeptAttachment[]>([]);
  const [facesBank, setFacesBank] = useState<FacesBankFace[]>([]);
  const [facesBankFilter, setFacesBankFilter] = useState("");
  const [remixSourceTitle, setRemixSourceTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const lipSyncRequested = narrationMode === "lip_sync" || creative.preferHeygenDub === "on";
  const creditCost = useMemo(
    () => (freeLeft > 0 ? 0 : creditCostForVideo({ preferLipSync: lipSyncRequested })),
    [freeLeft, lipSyncRequested]
  );
  const enoughCredits = freeLeft > 0 || (user?.credits ?? 0) >= (creditCost || CREDIT_NEW_VIDEO);
  const contentLocale = languageCodeFromCreative(creative) === "en" ? "en" : "he";
  const contentT = i18n.getFixedT(contentLocale, "createVideo");

  const MAX_VOICE_BYTES = 10 * 1024 * 1024;
  const MAX_REFERENCE_VIDEO_BYTES = 15 * 1024 * 1024;
  const MAX_INSERT_BYTES = 40 * 1024 * 1024;
  const MAX_LOGO_BYTES = 5 * 1024 * 1024;
  const MAX_VISUAL_FILES = 8;
  const MAX_VISUAL_BYTES = 5 * 1024 * 1024;

  const logoPreviewUrl = useMemo(() => (logoFile ? URL.createObjectURL(logoFile) : null), [logoFile]);
  useEffect(() => {
    return () => {
      if (logoPreviewUrl) URL.revokeObjectURL(logoPreviewUrl);
    };
  }, [logoPreviewUrl]);

  const visualPreviewUrls = useMemo(
    () => visualFiles.map((file) => ({ name: file.name, url: URL.createObjectURL(file) })),
    [visualFiles]
  );
  useEffect(() => {
    return () => {
      for (const item of visualPreviewUrls) URL.revokeObjectURL(item.url);
    };
  }, [visualPreviewUrls]);

  const productPreviewUrls = useMemo(
    () => productFiles.map((file) => ({ name: file.name, url: URL.createObjectURL(file) })),
    [productFiles]
  );
  useEffect(() => {
    return () => {
      for (const item of productPreviewUrls) URL.revokeObjectURL(item.url);
    };
  }, [productPreviewUrls]);

  useEffect(() => {
    if (sourceRunId) return;
    try {
      const saved = storageGet("reelmino:create-draft", "prompt2spot:create-draft");
      if (!saved) return;
      const draft = JSON.parse(saved) as {
        title?: string;
        prompt?: string;
        instructions?: string;
        exclusions?: string;
        videoGoal?: string;
        desiredAction?: string;
        targetAudience?: string;
        moods?: string[];
        platform?: string;
        narrationMode?: string;
        musicMode?: string;
        durationSeconds?: number;
        approvalMode?: ApprovalMode;
        creative?: CreativeOptions;
        catalogSelections?: Record<string, string | number>;
        businessName?: string;
        slogan?: string;
        websiteUrl?: string;
        primaryColor?: string;
        secondaryColor?: string;
        brandTemplateId?: string;
      };
      setTitle(draft.title ?? "");
      setPrompt(draft.prompt ?? "");
      setInstructions(draft.instructions ?? "");
      setExclusions(draft.exclusions ?? "");
      setShowExclusions(Boolean(draft.exclusions));
      setVideoGoal(draft.videoGoal ? (LEGACY_GOALS[draft.videoGoal] ?? draft.videoGoal) : "");
      setDesiredAction(draft.desiredAction ? (LEGACY_ACTIONS[draft.desiredAction] ?? draft.desiredAction) : "");
      setTargetAudience(draft.targetAudience ?? "");
      setMoods(Array.isArray(draft.moods) ? draft.moods.slice(0, 2).map((mood) => LEGACY_MOODS[mood] ?? mood) : []);
      setPlatform(draft.platform ?? "instagram_reels");
      setNarrationMode(draft.narrationMode ?? "voiceover");
      setMusicMode(draft.musicMode ?? "auto");
      if (draft.durationSeconds) setDurationSeconds(clampVideoDurationSeconds(draft.durationSeconds));
      if (draft.approvalMode) setApprovalMode(draft.approvalMode);
      if (draft.creative) {
        setCreative({
          ...draft.creative,
          ...(draft.creative.language
            ? { language: languageCodeFromCreative(draft.creative) ?? draft.creative.language }
            : {})
        });
      }
      if (draft.catalogSelections) setCatalogSelections(draft.catalogSelections);
      setBusinessName(draft.businessName ?? "");
      setSlogan(draft.slogan ?? "");
      setWebsiteUrl(draft.websiteUrl ?? "");
      setPrimaryColor(draft.primaryColor ?? "");
      setSecondaryColor(draft.secondaryColor ?? "");
      setBrandTemplateId(draft.brandTemplateId ?? "");
      if (draft.businessName || draft.brandTemplateId) setBrandingOpen(true);
    } catch {
      // Ignore an invalid local draft and start clean.
    }
  }, [sourceRunId]);

  // An idea typed on the landing page before signup wins over an older local draft.
  useEffect(() => {
    let cancelled = false;
    void apiGet<{ faces: FacesBankFace[] }>("/config/faces-bank")
      .then((payload) => {
        if (!cancelled) setFacesBank(payload.faces ?? []);
      })
      .catch(() => {
        if (!cancelled) setFacesBank([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (sourceRunId) return;
    const pending = takePendingBrief();
    if (!pending) return;
    setPrompt(pending);
    setPrefilledFromLanding(true);
    trackEvent("try_box_prefill", { idea_length: pending.length });
  }, [sourceRunId]);

  useEffect(() => {
    if (!sourceRunId) return;
    let cancelled = false;
    void (async () => {
      try {
        const run = await apiGet<ProjectRunView>(`/runs/${sourceRunId}`);
        if (cancelled) return;
        const briefOut = run.stages.find((stage) => stage.stage === "brief")?.output as
          | Pick<BriefOutput, "visualAnchors" | "voiceCloneSample" | "videoInsert" | "branding">
          | undefined;
        const form = remixFormFromBrief(run.brief, briefOut);
        setTitle(form.title);
        setPrompt(form.prompt);
        setInstructions(form.instructions);
        setExclusions(form.exclusions);
        setShowExclusions(Boolean(form.exclusions));
        setVideoGoal(form.videoGoal);
        setDesiredAction(form.desiredAction);
        setTargetAudience(form.targetAudience);
        setMoods(form.moods);
        setPlatform(form.platform);
        setNarrationMode(form.narrationMode);
        setMusicMode(form.musicMode);
        setDurationSeconds(clampVideoDurationSeconds(form.durationSeconds));
        setApprovalMode(form.approvalMode);
        setCreative(form.creative);
        setCatalogSelections(form.catalogSelections);
        setBusinessName(form.businessName);
        setSlogan(form.slogan);
        setWebsiteUrl(form.websiteUrl);
        setPrimaryColor(form.primaryColor);
        setSecondaryColor(form.secondaryColor);
        setBrandTemplateId(form.brandTemplateId);
        setKeptAttachments(form.keptAttachments);
        setRemixSourceTitle(run.brief.title);
        setTitleTouched(true);
        setGoalTouched(true);
        if (form.businessName || form.brandTemplateId) setBrandingOpen(true);
        if (remixHasAdvancedCreative(form.creative)) setAdvancedOpen(true);
        const keptInsert = form.keptAttachments.find((item) => item.role === "insert_clip");
        if (keptInsert?.insertAtSeconds != null) setInsertAtSeconds(keptInsert.insertAtSeconds);
        if (keptInsert?.audioSource) setInsertAudioSource(keptInsert.audioSource);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sourceRunId]);

  useEffect(() => {
    if (sourceRunId) return;
    setDraftStatus("saving");
    const timer = window.setTimeout(() => {
      const draft = {
        title,
        prompt,
        instructions,
        exclusions,
        videoGoal,
        desiredAction,
        targetAudience,
        moods,
        platform,
        narrationMode,
        musicMode,
        durationSeconds,
        approvalMode,
        creative,
        catalogSelections,
        businessName,
        slogan,
        websiteUrl,
        primaryColor,
        secondaryColor,
        brandTemplateId
      };
      try {
        storageSet("reelmino:create-draft", JSON.stringify(draft));
        setDraftSavedAt(new Date());
        setDraftStatus("saved");
      } catch {
        setDraftStatus("failed");
      }
    }, 700);
    return () => window.clearTimeout(timer);
  }, [
    sourceRunId,
    title,
    prompt,
    instructions,
    exclusions,
    videoGoal,
    desiredAction,
    targetAudience,
    moods,
    platform,
    narrationMode,
    musicMode,
    durationSeconds,
    approvalMode,
    creative,
    catalogSelections,
    businessName,
    slogan,
    websiteUrl,
    primaryColor,
    secondaryColor,
    brandTemplateId
  ]);

  useEffect(() => {
    if (sourceRunId) return;
    if (!titleTouched) {
      const suggested = suggestTitleFromPrompt(prompt);
      if (suggested) setTitle(suggested);
    }
    if (!goalTouched && prompt.trim().length > 12) {
      setVideoGoal(suggestGoalFromPrompt(prompt));
    }
  }, [prompt, sourceRunId, titleTouched, goalTouched]);

  useEffect(() => {
    const language = languageCodeFromCreative(creative);
    if (language) storeContentLanguage(language);
  }, [creative.language]);

  useEffect(() => {
    setDurationSeconds((current) => clampVideoDurationSeconds(current));
  }, []);

  const previewAspect = aspectRatioFromCreative(creative) ?? "9:16";
  const previewLogoSrc = logoPreviewUrl || templateLogoUrl;
  const previewBg = normalizeHexColor(secondaryColor) ?? "";
  const previewFg = contrastTextHex(previewBg || "#0D1117");
  const previewAccent = normalizeHexColor(primaryColor) ?? "#7ab5ff";
  const showBrandingPreview = Boolean(
    businessName.trim() || slogan.trim() || websiteUrl.trim() || previewLogoSrc || previewBg
  );

  function applyBrandTemplate(template: BrandTemplateView, varied: CreativeOptions) {
    setBrandTemplateId(template.id || "");
    if (template.businessName?.trim()) setBusinessName(template.businessName.trim());
    if (template.slogan?.trim()) setSlogan(template.slogan.trim());
    if (template.websiteUrl?.trim()) setWebsiteUrl(template.websiteUrl.trim());
    if (template.primaryColor) setPrimaryColor(template.primaryColor);
    if (template.secondaryColor) setSecondaryColor(template.secondaryColor);
    if (template.durationSeconds) {
      setDurationSeconds(clampVideoDurationSeconds(template.durationSeconds));
    }
    if (template.platform) setPlatform(template.platform);
    if (template.filmTemplate === "product_demo") setVideoGoal("product");
    setTemplateLogoUrl(template.logoUrl ?? null);
    if (template.logoUrl) setLogoFile(null);
    setCreative((previous) => {
      const next = { ...previous, ...varied };
      for (const key of lockedCreativeKeys) {
        const value = previous[key as keyof CreativeOptions];
        if (value != null && value !== "") {
          (next as Record<string, unknown>)[key] = value;
        }
      }
      return next;
    });
    setBrandingOpen(true);
  }

  function addVisualFiles(incoming: FileList | File[]) {
    const next = [...visualFiles];
    for (const file of Array.from(incoming)) {
      if (!file.type.startsWith("image/")) continue;
      if (file.size > MAX_VISUAL_BYTES) {
        setError(t("validation.characterTooLarge", { name: file.name }));
        continue;
      }
      if (next.some((f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified)) {
        continue;
      }
      if (next.length >= MAX_VISUAL_FILES) {
        setError(t("validation.characterLimit", { count: MAX_VISUAL_FILES }));
        break;
      }
      next.push(file);
    }
    setVisualFiles(next);
  }

  function removeVisualFile(index: number) {
    setVisualFiles((prev) => prev.filter((_, i) => i !== index));
  }

  function addProductFiles(incoming: FileList | File[]) {
    const next = [...productFiles];
    for (const file of Array.from(incoming)) {
      if (!file.type.startsWith("image/")) continue;
      if (file.size > MAX_VISUAL_BYTES) {
        setError(t("validation.productTooLarge", { name: file.name }));
        continue;
      }
      if (next.some((f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified)) {
        continue;
      }
      if (next.length >= MAX_VISUAL_FILES) {
        setError(t("validation.productLimit", { count: MAX_VISUAL_FILES }));
        break;
      }
      next.push(file);
    }
    setProductFiles(next);
  }

  function removeProductFile(index: number) {
    setProductFiles((prev) => prev.filter((_, i) => i !== index));
  }

  function addMixedFiles(incoming: FileList | File[]) {
    let hasReferenceVideo = Boolean(referenceVideoFile);
    let hasInsertVideo = Boolean(insertFile);
    const stills: File[] = [];
    for (const file of Array.from(incoming)) {
      const name = file.name.toLowerCase();
      if (file.type.startsWith("audio/")) {
        setVoiceFile(file);
        continue;
      }
      if (file.type.startsWith("video/")) {
        if (!hasReferenceVideo) {
          setReferenceVideoFile(file);
          hasReferenceVideo = true;
        } else if (!hasInsertVideo) {
          setInsertFile(file);
          hasInsertVideo = true;
        }
        continue;
      }
      if (file.type.startsWith("image/")) {
        if (/logo|לוגו/.test(name) && !logoFile) setLogoFile(file);
        else stills.push(file);
      }
    }
    if (stills.length) addProductFiles(stills);
  }

  function setCreativeField<K extends keyof CreativeOptions>(key: K, value: CreativeOptions[K] | "") {
    setLockedCreativeKeys((current) => (current.includes(String(key)) ? current : [...current, String(key)]));
    setCreative((prev) => {
      const next = { ...prev };
      if (value === "" || value == null) {
        delete next[key];
      } else {
        next[key] = value;
      }
      return next;
    });
  }

  function toggleMood(mood: string) {
    setMoods((current) => {
      if (current.includes(mood)) return current.filter((item) => item !== mood);
      if (current.length >= 2) return [current[1]!, mood];
      return [...current, mood];
    });
  }

  async function submit() {
    if (busy) return;
    if (!enoughCredits) {
      setError(t("validation.noCredits"));
      return;
    }
    if (!prompt.trim()) {
      setError(t("validation.required"));
      return;
    }
    if (voiceFile && !voiceConsent) {
      setError(t("validation.voiceConsent"));
      return;
    }
    if (voiceFile && voiceFile.size > MAX_VOICE_BYTES) {
      setError(t("validation.voiceSize"));
      return;
    }
    if (insertFile && insertFile.size > MAX_INSERT_BYTES) {
      setError(t("validation.insertSize"));
      return;
    }
    if (referenceVideoFile && referenceVideoFile.size > MAX_REFERENCE_VIDEO_BYTES) {
      setError(t("validation.referenceSize"));
      return;
    }
    if (logoFile && logoFile.size > MAX_LOGO_BYTES) {
      setError(t("validation.logoSize"));
      return;
    }
    if (visualFiles.length > MAX_VISUAL_FILES) {
      setError(t("validation.characterLimit", { count: MAX_VISUAL_FILES }));
      return;
    }
    if (visualFiles.some((f) => f.size > MAX_VISUAL_BYTES)) {
      setError(t("validation.characterAnyTooLarge"));
      return;
    }
    if (productFiles.length > MAX_VISUAL_FILES) {
      setError(t("validation.productLimit", { count: MAX_VISUAL_FILES }));
      return;
    }
    if (productFiles.some((f) => f.size > MAX_VISUAL_BYTES)) {
      setError(t("validation.productAnyTooLarge"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const replacedRoles = new Set<RemixKeptAttachment["role"]>();
      if (voiceFile) replacedRoles.add("voice_clone");
      if (referenceVideoFile) replacedRoles.add("reference_video");
      if (insertFile) replacedRoles.add("insert_clip");
      if (logoFile) replacedRoles.add("logo");
      const attachments: Array<{
        name: string;
        mimeType: string;
        kind: "image" | "video" | "audio" | "text" | "other";
        role: "anchor" | "scene" | "voice_clone" | "insert_clip" | "reference_video" | "logo" | "product";
        dataUrl?: string;
        gcsPath?: string;
        insertAtSeconds?: number;
        audioSource?: "clip" | "narration";
      }> = keptAttachments
        .filter((item) => !replacedRoles.has(item.role))
        .map((item) => ({
          name: item.name,
          mimeType: item.mimeType,
          kind: item.kind,
          role: item.role,
          gcsPath: item.gcsPath,
          ...(item.role === "insert_clip"
            ? { insertAtSeconds: Math.max(0, insertAtSeconds), audioSource: insertAudioSource }
            : {})
        }));
      attachments.push(
        ...(await Promise.all(
          visualFiles.map(async (file) => ({
            name: file.name,
            mimeType: file.type || "image/png",
            kind: file.type.startsWith("video/") ? ("video" as const) : ("image" as const),
            role: "anchor" as const,
            dataUrl: await fileToDataUrl(file)
          }))
        ))
      );
      attachments.push(
        ...(await Promise.all(
          productFiles.map(async (file) => ({
            name: file.name,
            mimeType: file.type || "image/png",
            kind: "image" as const,
            role: "product" as const,
            dataUrl: await fileToDataUrl(file)
          }))
        ))
      );
      if (voiceFile) {
        attachments.push({
          name: voiceFile.name,
          mimeType: voiceFile.type || "audio/mpeg",
          kind: "audio",
          role: "voice_clone",
          dataUrl: await fileToDataUrl(voiceFile)
        });
      }
      if (referenceVideoFile) {
        attachments.push({
          name: referenceVideoFile.name,
          mimeType: referenceVideoFile.type || "video/mp4",
          kind: "video",
          role: "reference_video",
          dataUrl: await fileToDataUrl(referenceVideoFile)
        });
      }
      if (insertFile) {
        attachments.push({
          name: insertFile.name,
          mimeType: insertFile.type || "video/mp4",
          kind: "video",
          role: "insert_clip",
          dataUrl: await fileToDataUrl(insertFile),
          insertAtSeconds: Math.max(0, insertAtSeconds),
          audioSource: insertAudioSource
        });
      }
      if (logoFile) {
        attachments.push({
          name: logoFile.name,
          mimeType: logoFile.type || "image/png",
          kind: "image",
          role: "logo",
          dataUrl: await fileToDataUrl(logoFile)
        });
      }
      const creativeWithBasics: CreativeOptions = {
        ...creative,
        videoOrientation: platform === "youtube" || platform === "website" ? "landscape" : "portrait",
        preferHeygenDub: lipSyncRequested ? "on" : "off",
        ...(musicMode === "calm" ? { musicTempo: "איטי" } : {}),
        ...(musicMode === "energetic" ? { musicTempo: "מהיר" } : {})
      };
      const creativeRecord = creativeWithBasics as Record<string, unknown>;
      // Built-in creative values are the shared schema's wire format. Catalog codes
      // belong in the historical snapshot only; they can differ (for example,
      // subtitleRotation "-8" has the stable catalog code "tilt_left").
      const creativePayload = creativePayloadForRequest(creativeWithBasics);
      const catalogSnapshot = catalog.fields.flatMap((field) => {
        const selected = creativeRecord[field.key] ?? catalogSelections[field.key];
        if (selected == null || selected === "") return [];
        const option = field.options.find(
          (candidate) => candidate.value === String(selected) || candidate.code === String(selected)
        );
        return [
          {
            fieldKey: field.key,
            fieldLabel: field.label,
            ...(option ? { optionCode: option.code, optionLabel: option.label } : {}),
            value: typeof selected === "number" ? selected : String(selected)
          }
        ];
      });
      // The database catalog can lag a deployment. Snapshot selected built-ins
      // from the shared definitions as well so new controls remain reproducible.
      const missingBuiltInSnapshot = CREATIVE_FIELD_SECTIONS.flatMap((section) =>
        section.fields.flatMap((field) => {
          if (catalog.byKey.has(String(field.key))) return [];
          const selected = creativeRecord[String(field.key)];
          if (selected == null || selected === "") return [];
          const option = field.options?.find(
            (candidate) => candidate.value === String(selected) || candidate.code === String(selected)
          );
          return [
            {
              fieldKey: String(field.key),
              fieldLabel: uiLocale === "en" ? (field.labelEn ?? field.labelHe) : field.labelHe,
              ...(option
                ? {
                    optionCode: option.code,
                    optionLabel: uiLocale === "en" ? (option.labelEn ?? option.labelHe) : option.labelHe
                  }
                : {}),
              value: typeof selected === "number" ? selected : String(selected)
            }
          ];
        })
      );
      const creativeCatalogSnapshot = [...catalogSnapshot, ...missingBuiltInSnapshot];
      const primaryHex = normalizeHexColor(primaryColor);
      const secondaryHex = normalizeHexColor(secondaryColor);
      const brandingPayload =
        businessName.trim() || slogan.trim() || websiteUrl.trim() || primaryHex || secondaryHex
          ? {
              ...(businessName.trim() ? { businessName: businessName.trim() } : {}),
              ...(slogan.trim() ? { slogan: slogan.trim() } : {}),
              ...(websiteUrl.trim() ? { websiteUrl: websiteUrl.trim() } : {}),
              ...(primaryHex ? { primaryColor: primaryHex } : {}),
              ...(secondaryHex ? { secondaryColor: secondaryHex } : {})
            }
          : undefined;
      const resolvedTitle = title.trim() || suggestTitleFromPrompt(prompt) || t("summary.untitled");
      const resolvedGoal = videoGoal || suggestGoalFromPrompt(prompt);
      const run = await apiPost<ProjectRunView>("/runs", {
        ...(sourceRunId ? { parentRunId: sourceRunId } : {}),
        brief: {
          title: resolvedTitle,
          sourceText: [
            resolvedGoal ? contentT("brief.goal", { value: contentT(`goals.${resolvedGoal}`) }) : "",
            prompt.trim(),
            desiredAction ? contentT("brief.action", { value: contentT(`actions.${desiredAction}`) }) : "",
            moods.length ? contentT("brief.mood", { value: moods.map((mood) => contentT(`moods.${mood}`)).join(", ") }) : "",
            contentT("brief.platform", { value: contentT(`platforms.${platform}`) })
          ]
            .filter(Boolean)
            .join("\n"),
          ...((instructions.trim() || exclusions.trim() || narrationMode !== "voiceover" || musicMode === "none")
            ? {
                instructions: [
                  instructions.trim(),
                  narrationMode === "none"
                    ? contentT("brief.noNarration")
                    : narrationMode === "dialogue"
                      ? contentT("brief.dialogue")
                      : "",
                  musicMode === "none" ? contentT("brief.noMusic") : "",
                  exclusions.trim() ? contentT("brief.exclusions", { value: exclusions.trim() }) : ""
                ]
                  .filter(Boolean)
                  .join("\n")
              }
            : {}),
          ...(targetAudience.trim() ? { targetAudience: targetAudience.trim() } : {}),
          language: languageCodeFromCreative(creativeWithBasics) ?? "en",
          durationSeconds: clampVideoDurationSeconds(durationSeconds),
          aspectRatio: aspectRatioFromCreative(creativeWithBasics) ?? "9:16",
          budgetMode: true,
          approvalMode,
          attachments,
          ...(creativePayload ? { creative: creativePayload } : {}),
          ...(creativeCatalogSnapshot.length ? { creativeCatalogSnapshot } : {}),
          ...(brandingPayload ? { branding: brandingPayload } : {}),
          ...(brandTemplateId ? { brandTemplateId } : {})
        }
      });
      storageRemove("reelmino:create-draft", "prompt2spot:create-draft");
      onCreated(run);
    } catch (err) {
      const e = err as Error & { code?: string; details?: { reason?: string; profile?: string } };
      if (e.code === "insufficient_credits") {
        onNeedCredits();
        return;
      }
      if (e.code === "service_unavailable" || e.code === "service_busy") {
        const profile = e.details?.profile;
        const reasonKey =
          e.details?.reason === "no_funds"
            ? "serviceNoFunds"
            : e.details?.reason === "auth"
              ? "serviceAuth"
              : e.details?.reason === "billing_failure"
                ? "serviceBilling"
                : e.details?.reason === "not_configured"
                  ? "serviceNotConfigured"
                  : "";
        setError(
          profile && isRenderProfileId(profile) && reasonKey
            ? t("validation.serviceUnavailable", {
                model: renderProfileLabel(profile, uiLocale === "en" ? "en" : "he"),
                reason: t(`validation.${reasonKey}`)
              })
            : t("validation.serviceBusy")
        );
        return;
      }
      setError(
        e.code === "validation_error"
          ? t("validation.server", { detail: e.message.replace(/^Invalid request:\s*/i, "") })
          : e.message
      );
    } finally {
      setBusy(false);
    }
  }

  const builtInKeys = new Set([
    ...CREATIVE_FIELD_SECTIONS.flatMap((section) => section.fields.map((field) => String(field.key))),
    "voiceType"
  ]);
  const fieldsFor = (sectionId: string) =>
    (CREATIVE_FIELD_SECTIONS.find((section) => section.id === sectionId)?.fields ?? []).map((field) => {
      const managed =
        field.key === "voiceCharacter" ? undefined : catalog.byKey.get(String(field.key));
      if (!managed) {
        return {
          ...field,
          labelHe: uiLocale === "en" ? (field.labelEn ?? field.labelHe) : field.labelHe,
          options: field.options?.map((option) => ({
            ...option,
            labelHe: uiLocale === "en" ? (option.labelEn ?? option.labelHe) : option.labelHe
          }))
        };
      }
      return {
        ...field,
        labelHe: managed.label,
        options:
          field.kind === "select"
            ? managed.options.map((option) => ({
                value: option.value,
                code: option.code,
                labelHe: option.label,
                labelEn: option.label
              }))
            : field.options
      };
    });
  const customCatalogFields = catalog.fields.filter((field) => !builtInKeys.has(field.key));
  const basicKeys = new Set<keyof CreativeOptions>([
    "videoOrientation",
    "language",
    "targetAudience",
    "filmTemplate",
    "karaokeCaptions"
  ]);
  const lookKeys = new Set<keyof CreativeOptions>([
    "location",
    "timeOfDay",
    "weather",
    "wardrobe",
    "characterType",
    "lighting"
  ]);
  const lookFields = ["brief", "script", "visual"].flatMap((id) => fieldsFor(id)).filter((field) =>
    lookKeys.has(field.key as keyof CreativeOptions)
  );
  const advancedGroups = [
    {
      id: "format",
      title: t("advanced.groups.format.title"),
      description: t("advanced.groups.format.description"),
      fields: fieldsFor("envelope").filter((field) => !basicKeys.has(field.key))
    },
    {
      id: "visual-style",
      title: t("advanced.groups.visualStyle.title"),
      description: t("advanced.groups.visualStyle.description"),
      fields: [...fieldsFor("brief"), ...fieldsFor("visual").filter((field) => field.key === "lighting")].filter(
        (field) =>
          !basicKeys.has(field.key) &&
          !lookKeys.has(field.key) &&
          field.key !== "filmStyle" &&
          !LOGO_FIELD_KEYS.has(field.key)
      )
    },
    {
      id: "script",
      title: t("advanced.groups.script.title"),
      description: t("advanced.groups.script.description"),
      fields: fieldsFor("script").filter((field) => !lookKeys.has(field.key))
    },
    {
      id: "voice",
      title: t("advanced.groups.voice.title"),
      description: t("advanced.groups.voice.description"),
      fields: [
        ...fieldsFor("dubbing"),
        ...fieldsFor("render").filter((field) => field.key === "preferHeygenDub")
      ]
    },
    {
      id: "music",
      title: t("advanced.groups.music.title"),
      description: t("advanced.groups.music.description"),
      fields: fieldsFor("music")
    },
    {
      id: "camera",
      title: t("advanced.groups.camera.title"),
      description: t("advanced.groups.camera.description"),
      fields: [
        ...fieldsFor("visual").filter((field) => field.key !== "lighting" && field.key !== "faceMode"),
        ...fieldsFor("render").filter(
          (field) => field.key !== "preferHeygenDub" && !basicKeys.has(field.key)
        )
      ]
    }
  ];
  const requiredMissing = [
    !prompt.trim() ? t("summary.descriptionField") : "",
    voiceFile && !voiceConsent ? t("summary.voiceConsentField") : "",
    !enoughCredits ? t("summary.creditsField") : ""
  ].filter(Boolean);
  const requiredComplete = requiredMissing.length ? 0 : 1;
  const estimatedMinutesMin = Math.max(4, Math.ceil(durationSeconds / 15) * 2);
  const estimatedMinutesMax = estimatedMinutesMin + 4;
  const materialCount =
    visualFiles.length +
    productFiles.length +
    Number(Boolean(voiceFile)) +
    Number(Boolean(referenceVideoFile)) +
    Number(Boolean(insertFile)) +
    Number(Boolean(logoFile)) +
    keptAttachments.length;
  const keptInsert = keptAttachments.find((item) => item.role === "insert_clip");
  const showInsertOptions = Boolean(insertFile || (!!keptInsert && !insertFile));
  const isRemix = Boolean(sourceRunId);

  return (
    <div className={`create-form${adjustmentsOpen ? " adjustments-open" : ""}`} dir={i18n.dir()}>
      <header className="create-page-header">
        <button type="button" className="button-secondary back-button" onClick={onCancel}>
          <span aria-hidden>{i18n.dir() === "rtl" ? "→" : "←"}</span>
          {t("create.back")}
        </button>
        <div className="page-heading">
          <p className="eyebrow">{isRemix ? t("create.remixEyebrow") : t("create.eyebrow")}</p>
          <h1>{isRemix ? t("create.remixTitle") : t("create.title")}</h1>
          <p className="muted">{isRemix ? t("create.remixSubtitle") : t("create.subtitle")}</p>
          {isRemix ? null : (
            <small className="draft-status" aria-live="polite">
              {draftStatus === "saving"
                ? t("create.draftSaving")
                : draftStatus === "failed"
                  ? t("create.draftFailed")
                  : draftSavedAt
                    ? t("create.draftSaved")
                    : t("create.draftActive")}
            </small>
          )}
        </div>
      </header>
      <nav className="create-progress" aria-label={t("progress.aria")}>
        <span className="is-active"><i>1</i><span className="progress-label">{t("progress.idea")}</span></span>
        <span><i>2</i><span className="progress-label">{t("progress.script")}</span></span>
        <span><i>3</i><span className="progress-label">{t("progress.audio")}</span></span>
        <span><i>4</i><span className="progress-label">{t("progress.review")}</span></span>
      </nav>
      <div className="create-layout">
      <div className="create-main">
      {isRemix ? (
        <section className="billing-banner remix-banner">
          <span className="banner-icon" aria-hidden>↻</span>
          <div>
            <p className="eyebrow">{t("create.remixFrom", { title: remixSourceTitle || title })}</p>
            <p>{t("create.remixCredit", { count: CREDIT_NEW_VIDEO })}</p>
          </div>
        </section>
      ) : null}
      {freeLeft > 0 ? (
        <p className="credit-info-line">
          <span aria-hidden>✦</span>
          {t("credits.free", { count: freeLeft })}
          <small>{t("credits.proposalUsesFree", { remaining: Math.max(0, freeLeft - 1) })}</small>
        </p>
      ) : null}
      <section className="create-topic-card" aria-labelledby="video-details-heading">
        <div className="form-section-heading">
          <span className="form-section-icon" aria-hidden>✦</span>
          <div>
            <h2 id="video-details-heading">{t("details.heading")}</h2>
            <p>{t("details.help")}</p>
          </div>
        </div>

        {prefilledFromLanding ? (
          <p className="prefill-note" role="status">
            {t("details.prefilledFromLanding")}
          </p>
        ) : null}
        <label className="field-block">
          {t("details.promptLabel")} <span className="required-mark">{t("common.required")}</span>
          <textarea
            rows={6}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t("details.promptExample")}
          />
        </label>

        <div className="quick-choice-row" aria-label={t("quick.language")}>
          <fieldset className="choice-fieldset">
            <legend>{t("quick.language")}</legend>
            <div className="choice-chips">
              {CONTENT_LANGUAGES.map(([value, labelKey]) => (
                <button
                  key={value}
                  type="button"
                  className={String(creative.language ?? "en") === value ? "is-selected" : ""}
                  aria-pressed={String(creative.language ?? "en") === value}
                  onClick={() => setCreativeField("language", value as never)}
                >
                  {t(`languages.${labelKey}`)}
                </button>
              ))}
            </div>
            <small className="field-help">{t("basic.contentLanguageHelp")}</small>
          </fieldset>
          <fieldset className="choice-fieldset">
            <legend>{t("quick.format")}</legend>
            <div className="choice-chips">
              <button
                type="button"
                className={previewAspect !== "16:9" ? "is-selected" : ""}
                aria-pressed={previewAspect !== "16:9"}
                onClick={() => {
                  setPlatform("instagram_reels");
                  setCreativeField("videoOrientation", "portrait");
                }}
              >
                {t("quick.portrait")}
              </button>
              <button
                type="button"
                className={previewAspect === "16:9" ? "is-selected" : ""}
                aria-pressed={previewAspect === "16:9"}
                onClick={() => {
                  setPlatform("youtube");
                  setCreativeField("videoOrientation", "landscape");
                }}
              >
                {t("quick.landscape")}
              </button>
            </div>
          </fieldset>
        </div>

        <fieldset className="choice-fieldset duration-picker">
          <legend>{t("basic.duration")}</legend>
          <div className="choice-chips">
            {[...durationOptions].map((seconds) => (
              <button
                key={seconds}
                type="button"
                className={durationSeconds === seconds ? "is-selected" : ""}
                aria-pressed={durationSeconds === seconds}
                onClick={() => setDurationSeconds(seconds)}
              >
                {t("quick.duration", { count: seconds })}
              </button>
            ))}
          </div>
        </fieldset>

        {brandTemplateId ? <p className="brand-template-run-hint">{t("branding.templates.productHint")}</p> : null}

        <p className="active-settings-summary">
          {t(`languages.${CONTENT_LANGUAGES.find(([value]) => value === String(creative.language ?? "en"))?.[1] ?? "English"}`)}
          {" · "}
          {previewAspect === "16:9" ? t("quick.landscape") : t("quick.portrait")}
          {" · "}
          {t("quick.duration", { count: durationSeconds })}
          {" · "}
          {t(`narration.${narrationMode}`)}
          {" · "}
          {t(`music.${musicMode}`)}
          {lockedCreativeKeys.length ? <span className="origin-tag">{t("quick.customized")}</span> : null}
        </p>
        <button
          type="button"
          className={`adjustments-open-btn${adjustmentsOpen ? " is-open" : ""}`}
          aria-expanded={adjustmentsOpen}
          onClick={() => setAdjustmentsOpen((open) => !open)}
        >
          <span className="adjustments-open-icon" aria-hidden>⚙</span>
          <span className="adjustments-open-text">
            <strong>{adjustmentsOpen ? t("quick.hideAdjustments") : t("quick.moreAdjustments")}</strong>
            <small>{t("quick.moreAdjustmentsHint")}</small>
          </span>
          <span className="adjustments-open-chevron" aria-hidden>⌄</span>
        </button>

        <div className={`create-adjustments-sheet${adjustmentsOpen ? " is-open" : ""}`}>
          <header className="adjustments-sheet-header">
            <h2>{t("quick.moreAdjustments")}</h2>
            <button type="button" className="button-secondary" onClick={() => setAdjustmentsOpen(false)}>
              {t("quick.closeAdjustments")}
            </button>
          </header>
        <label className="field-block">
          {t("details.title")}
          <input
            value={title}
            maxLength={200}
            onChange={(e) => {
              setTitleTouched(true);
              setTitle(e.target.value);
            }}
            placeholder={t("details.titlePlaceholder")}
          />
          <small className="field-help">{t("details.titleHelp")}</small>
        </label>
        <fieldset className="choice-fieldset">
          <legend>{t("details.goal")}</legend>
          <div className="choice-chips">
            {VIDEO_GOALS.map((goal) => (
              <button
                key={goal}
                type="button"
                className={videoGoal === goal ? "is-selected" : ""}
                onClick={() => {
                  setGoalTouched(true);
                  setVideoGoal(goal);
                }}
              >
                {t(`goals.${goal}`)}
              </button>
            ))}
          </div>
          <small className="field-help">{t("details.goalHelp")}</small>
        </fieldset>
        <div className="common-fields-grid">
          <label className="field-block">
            {t("details.audience")} <span className="optional-mark">{t("common.optional")}</span>
            <input
              value={targetAudience}
              onChange={(e) => setTargetAudience(e.target.value)}
              placeholder={t("details.audiencePlaceholder")}
            />
          </label>
          <label className="field-block">
            {t("details.action")} <span className="optional-mark">{t("common.optional")}</span>
            <select value={desiredAction} onChange={(e) => setDesiredAction(e.target.value)}>
              <option value="">{t("details.actionAuto")}</option>
              {DESIRED_ACTIONS.map((action) => (
                <option key={action} value={action}>{t(`actions.${action}`)}</option>
              ))}
            </select>
          </label>
        </div>

        <fieldset className="choice-fieldset">
          <legend>{t("details.mood")} <span className="optional-mark">{t("details.moodLimit")}</span></legend>
          <div className="choice-chips">
            {MOOD_OPTIONS.map((mood) => (
              <button
                key={mood}
                type="button"
                className={moods.includes(mood) ? "is-selected" : ""}
                aria-pressed={moods.includes(mood)}
                onClick={() => toggleMood(mood)}
              >
                {t(`moods.${mood}`)}
              </button>
            ))}
          </div>
          <small className="field-help">{t("details.moodHelp")}</small>
        </fieldset>

        <section className="film-style-picker" aria-labelledby="film-style-heading">
          <div className="form-section-heading">
            <span className="form-section-icon" aria-hidden>🎞</span>
            <div>
              <h2 id="film-style-heading">{t("filmStyle.heading")}</h2>
              <p>{t("filmStyle.help")}</p>
            </div>
          </div>
          <div className="choice-chips film-style-categories">
            {FILM_STYLE_CATEGORIES.map((category) => (
              <button
                key={category.id}
                type="button"
                className={filmStyleCategory === category.id ? "is-selected" : ""}
                aria-pressed={filmStyleCategory === category.id}
                onClick={() => setFilmStyleCategory(category.id)}
              >
                {uiLocale === "en" ? category.labelEn : category.labelHe}
              </button>
            ))}
          </div>
          <div className="film-style-grid">
            <button
              type="button"
              className={`film-style-card${!creative.filmStyle ? " is-selected" : ""}`}
              aria-pressed={!creative.filmStyle}
              onClick={() => setCreativeField("filmStyle", "")}
            >
              <strong>{t("filmStyle.none")}</strong>
              <small>{t("filmStyle.noneHelp")}</small>
            </button>
            {filmStylesInCategory(filmStyleCategory).map((style) => (
              <button
                key={style.id}
                type="button"
                className={`film-style-card${creative.filmStyle === style.id ? " is-selected" : ""}`}
                aria-pressed={creative.filmStyle === style.id}
                onClick={() =>
                  setCreativeField("filmStyle", creative.filmStyle === style.id ? "" : style.id)
                }
              >
                <strong>{uiLocale === "en" ? style.labelEn : style.labelHe}</strong>
                <small>{uiLocale === "en" ? style.blurbEn : style.blurbHe}</small>
              </button>
            ))}
          </div>
        </section>

        <label className="field-block">
          {t("details.instructions")} <span className="optional-mark">{t("common.optional")}</span>
          <textarea
            rows={3}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder={t("details.instructionsPlaceholder")}
          />
        </label>
        <button type="button" className="inline-disclosure" onClick={() => setShowExclusions((value) => !value)}>
          {showExclusions ? t("details.hideExclusions") : t("details.addExclusions")}
        </button>
        {showExclusions ? (
          <label className="field-block">
            {t("details.exclusions")}
            <textarea
              rows={3}
              value={exclusions}
              onChange={(e) => setExclusions(e.target.value)}
              placeholder={t("details.exclusionsPlaceholder")}
            />
          </label>
        ) : null}
        </div>
      </section>
      <section className="create-topic-card materials-section" aria-labelledby="materials-heading">
        <div className="form-section-heading">
          <span className="form-section-icon" aria-hidden>◫</span>
          <div>
            <h2 id="materials-heading">{t("materials.heading")} <span className="optional-mark">{t("common.optional")}</span></h2>
            <p>{isMobile ? t("materials.mobileHelp") : t("materials.help")}</p>
          </div>
        </div>
        {isMobile ? (
          <div className="camera-capture-row">
            <CameraCaptureButton
              capture="user"
              label={t("materials.captureSelf")}
              disabled={visualFiles.length >= MAX_VISUAL_FILES}
              onFiles={(files) => addVisualFiles(files)}
            />
            <CameraCaptureButton
              capture="environment"
              label={t("materials.captureProduct")}
              disabled={productFiles.length >= MAX_VISUAL_FILES}
              onFiles={(files) => addProductFiles(files)}
            />
            <p className="field-help">{t("materials.captureHint")}</p>
          </div>
        ) : null}
        <label className="unified-upload-zone">
          <span className="upload-zone-icon" aria-hidden>↑</span>
          <strong>{isMobile ? t("materials.dropMobile") : t("materials.drop")}</strong>
          <small>{isMobile ? t("materials.chooseMobile") : t("materials.choose")}</small>
          <input
            type="file"
            accept="image/*,video/mp4,video/webm,video/quicktime,audio/*"
            multiple
            onChange={(e) => {
              if (e.target.files?.length) addMixedFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
        <p className="materials-classification-note">
          {t("materials.classification")}
        </p>
        {keptAttachments.length ? (
          <>
            <p className="materials-classification-note">{t("materials.keptHelp")}</p>
            <ul className="kept-files-list">
            {keptAttachments.map((item, index) => (
              <li key={`${item.role}-${item.gcsPath}-${index}`} className="visual-file-item">
                <span className="kept-file-role">{t(`materials.keptRoles.${item.role}`)}</span>
                <span className="visual-file-name" title={item.name}>
                  {item.name}
                </span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() =>
                    setKeptAttachments((current) => current.filter((_, currentIndex) => currentIndex !== index))
                  }
                >
                  {t("common.remove")}
                </button>
              </li>
            ))}
          </ul>
          </>
        ) : null}
        <details className="material-role-details">
          <summary>
            <span>{t("materials.manage")}</span>
            <strong>{materialCount ? t("materials.uploaded", { count: materialCount }) : t("materials.manual")}</strong>
          </summary>
          <div className="material-role-body">
      <label className="file-row">
        {t("materials.characters")}
        <input
          type="file"
          accept="image/*"
          multiple
          onChange={(e) => {
            if (e.target.files?.length) addVisualFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <small className="muted">
          {t("materials.charactersHelp", { count: MAX_VISUAL_FILES })}
        </small>
      </label>
      {visualFiles.length ? (
        <ul className="visual-files-list">
          {visualPreviewUrls.map((item, index) => (
            <li key={`${item.name}-${index}`} className="visual-file-item">
              <img src={item.url} alt={t("materials.characterAlt", { name: item.name })} className="visual-file-thumb" />
              <span className="visual-file-name" title={item.name}>
                {item.name}
              </span>
              <button type="button" className="link-btn" onClick={() => removeVisualFile(index)}>
                {t("common.remove")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <label className="file-row">
        {t("materials.products")}
        <input
          type="file"
          accept="image/*"
          multiple
          onChange={(e) => {
            if (e.target.files?.length) addProductFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <small className="muted">
          {t("materials.productsHelp", { count: MAX_VISUAL_FILES })}
        </small>
      </label>
      {productFiles.length ? (
        <ul className="visual-files-list">
          {productPreviewUrls.map((item, index) => (
            <li key={`product-${item.name}-${index}`} className="visual-file-item">
              <img src={item.url} alt={t("materials.productAlt", { name: item.name })} className="visual-file-thumb" />
              <span className="visual-file-name" title={item.name}>
                {item.name}
              </span>
              <button type="button" className="link-btn" onClick={() => removeProductFile(index)}>
                {t("common.remove")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <label className="file-row">
        {t("materials.voice")}
        <input
          type="file"
          accept="audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/mp4,audio/m4a,.mp3,.wav,.m4a"
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            setVoiceFile(file);
            if (!file) setVoiceConsent(false);
          }}
        />
        <small className="muted">
          {t("materials.voiceHelp")}
        </small>
      </label>
      {voiceFile ? (
        <label className="consent-row">
          <input type="checkbox" checked={voiceConsent} onChange={(e) => setVoiceConsent(e.target.checked)} />
          {t("materials.voiceConsent")}
        </label>
      ) : null}
      <label className="file-row">
        {t("materials.reference")}
        <input
          type="file"
          accept="video/mp4,video/webm,video/quicktime,.mp4,.mov,.webm"
          onChange={(e) => setReferenceVideoFile(e.target.files?.[0] ?? null)}
        />
        <small className="muted">
          {t("materials.referenceHelp")}
        </small>
        {referenceVideoFile ? (
          <span className="upload-status">
            {t("materials.referenceSelected", { name: referenceVideoFile.name })}
            <button
              type="button"
              className="link-btn"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setReferenceVideoFile(null);
              }}
            >
              {t("common.remove")}
            </button>
          </span>
        ) : null}
      </label>
      <label className="file-row">
        {t("materials.insert")}
        <input
          type="file"
          accept="video/mp4,video/webm,video/quicktime,.mp4,.mov,.webm"
          onChange={(e) => setInsertFile(e.target.files?.[0] ?? null)}
        />
        <small className="muted">{t("materials.insertHelp")}</small>
      </label>
      {showInsertOptions ? (
        <div className="insert-clip-options">
          <label>
            {t("materials.insertAt")}
            <input
              type="number"
              min={0}
              max={Math.max(0, durationSeconds - 1)}
              step={0.5}
              value={insertAtSeconds}
              onChange={(e) => setInsertAtSeconds(Number(e.target.value) || 0)}
            />
          </label>
          <fieldset className="approval-fieldset">
            <legend>{t("materials.insertAudio")}</legend>
            <label>
              <input
                type="radio"
                checked={insertAudioSource === "clip"}
                onChange={() => setInsertAudioSource("clip")}
              />
              {t("materials.originalAudio")}
            </label>
            <label>
              <input
                type="radio"
                checked={insertAudioSource === "narration"}
                onChange={() => setInsertAudioSource("narration")}
              />
              {t("materials.narrationAudio")}
            </label>
          </fieldset>
        </div>
      ) : null}
          </div>
        </details>
      </section>
      <section className="create-topic-card basic-settings-section adjustments-only" aria-labelledby="basic-settings-heading">
        <div className="form-section-heading">
          <span className="form-section-icon" aria-hidden>◎</span>
          <div>
            <h2 id="basic-settings-heading">{t("basic.heading")}</h2>
            <p>{t("basic.help")}</p>
          </div>
        </div>
        <fieldset className="choice-fieldset duration-picker">
          <legend>{t("basic.duration")}</legend>
          <div className="choice-chips">
            {[...durationOptions].map((seconds) => (
              <button
                key={seconds}
                type="button"
                className={durationSeconds === seconds ? "is-selected" : ""}
                aria-pressed={durationSeconds === seconds}
                onClick={() => setDurationSeconds(seconds)}
              >
                {t("common.secondsShort", { count: seconds })}
              </button>
            ))}
          </div>
          <small className="field-help">{t("basic.durationHelp")}</small>
        </fieldset>

        <div className="common-fields-grid common-fields-grid-three">
          <label className="field-block">
            {t("basic.platform")}
            <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
              {["instagram_reels", "tiktok", "youtube_shorts", "linkedin", "youtube", "website"].map((code) => (
                <option key={code} value={code}>{t(`platforms.${code}`)}</option>
              ))}
            </select>
          </label>
          <label className="field-block">
            {t("basic.contentLanguage")}
            <select
              value={String(creative.language ?? "en")}
              onChange={(e) => setCreativeField("language", e.target.value as never)}
            >
              {CONTENT_LANGUAGES.map(([value, labelKey]) => (
                <option key={value} value={value}>{t(`languages.${labelKey}`)}</option>
              ))}
            </select>
            <small className="field-help">{t("basic.contentLanguageHelp")}</small>
          </label>
          <label className="field-block">
            {t("basic.filmType")}
            <select
              value={String(creative.filmTemplate ?? "social_explainer")}
              onChange={(e) => setCreativeField("filmTemplate", e.target.value as never)}
            >
              {["social_explainer", "product_demo", "testimonial", "public_service_explainer", "corporate_product"].map((code) => (
                <option key={code} value={code}>{t(`filmTypes.${code}`)}</option>
              ))}
            </select>
          </label>
          <label className="field-block">
            {t("basic.narration")}
            <select value={narrationMode} onChange={(e) => setNarrationMode(e.target.value)}>
              {["voiceover", "dialogue", "lip_sync", "none"].map((code) => (
                <option key={code} value={code}>{t(`narration.${code}`)}</option>
              ))}
            </select>
          </label>
          <label className="field-block">
            {t("basic.music")}
            <select value={musicMode} onChange={(e) => setMusicMode(e.target.value)}>
              {["auto", "calm", "energetic", "none"].map((code) => (
                <option key={code} value={code}>{t(`music.${code}`)}</option>
              ))}
            </select>
          </label>
          <label className="field-block">
            {t("basic.captions")}
            <select
              value={String(creative.karaokeCaptions ?? "on")}
              onChange={(e) => setCreativeField("karaokeCaptions", e.target.value as never)}
            >
              <option value="on">{t("captions.on")}</option>
              <option value="off">{t("captions.off")}</option>
            </select>
          </label>
        </div>
      <fieldset className="approval-fieldset approval-card-picker">
        <legend>{t("approval.heading")}</legend>
        <label>
          <input type="radio" checked={approvalMode === "auto"} onChange={() => setApprovalMode("auto")} />
          <span><strong>{t("approval.autoTitle")}</strong><small>{t("approval.autoHelp")}</small></span>
        </label>
        <label>
          <input
            type="radio"
            checked={approvalMode === "auto_until_render"}
            onChange={() => setApprovalMode("auto_until_render")}
          />
          <span><strong>{t("approval.previewTitle")}</strong><small>{t("approval.previewHelp")}</small></span>
        </label>
        <label>
          <input type="radio" checked={approvalMode === "manual"} onChange={() => setApprovalMode("manual")} />
          <span><strong>{t("approval.manualTitle")}</strong><small>{t("approval.manualHelp")}</small></span>
        </label>
      </fieldset>
      </section>

      <section className="create-topic-card look-settings-section adjustments-only" aria-labelledby="look-settings-heading">
        <div className="form-section-heading">
          <span className="form-section-icon" aria-hidden>◐</span>
          <div>
            <h2 id="look-settings-heading">{t("look.heading")}</h2>
            <p>{t("look.help")}</p>
          </div>
        </div>
        <div className="common-fields-grid common-fields-grid-three">
          {lookFields.map((field) => (
            <label key={String(field.key)} className="field-block">
              {field.labelHe}
              <select
                value={String(creative[field.key] ?? "")}
                onChange={(event) => setCreativeField(field.key, (event.target.value || "") as never)}
              >
                <option value="">{t("advanced.auto")}</option>
                {(field.options ?? []).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.labelHe}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </section>

      <section className="create-topic-card faces-bank-section adjustments-only" aria-labelledby="faces-bank-heading">
        <div className="form-section-heading">
          <span className="form-section-icon" aria-hidden>☺</span>
          <div>
            <h2 id="faces-bank-heading">{t("facesBank.heading")}</h2>
            <p>{t("facesBank.help")}</p>
          </div>
        </div>
        <div className="faces-bank-modes">
          {(["auto", "off", "explicit"] as const).map((mode) => (
            <label key={mode}>
              <input
                type="radio"
                name="faceMode"
                checked={(creative.faceMode ?? "auto") === mode}
                onChange={() =>
                  setCreative((previous) => ({
                    ...previous,
                    faceMode: mode,
                    ...(mode !== "explicit" ? { faceId: undefined, faceIdB: undefined } : {})
                  }))
                }
              />
              <span>{t(`facesBank.modes.${mode}`)}</span>
            </label>
          ))}
        </div>
        {visualFiles.length ? <p className="muted">{t("facesBank.userPhotosWin")}</p> : null}
        {!facesBank.length ? <p className="muted">{t("facesBank.empty")}</p> : null}
        {facesBank.length && (creative.faceMode ?? "auto") !== "off" ? (
          <>
            <label className="field-block">
              {t("facesBank.filter")}
              <input
                value={facesBankFilter}
                onChange={(event) => setFacesBankFilter(event.target.value)}
                placeholder={t("facesBank.filterPlaceholder")}
              />
            </label>
            <div className="faces-bank-grid">
              {facesBank
                .filter((face) => {
                  const q = facesBankFilter.trim().toLowerCase();
                  if (!q) return true;
                  return [face.id, face.labelHe, face.labelEn, face.ageGroup, face.gender, face.ethnicity, face.religion, face.style, ...(face.tags ?? [])]
                    .join(" ")
                    .toLowerCase()
                    .includes(q);
                })
                .map((face) => {
                  const selected = creative.faceId === face.id || creative.faceIdB === face.id;
                  return (
                    <button
                      key={face.id}
                      type="button"
                      className={`faces-bank-card${selected ? " selected" : ""}`}
                      onClick={() =>
                        setCreative((previous) => {
                          if (previous.faceId === face.id) {
                            return { ...previous, faceMode: "explicit", faceId: previous.faceIdB, faceIdB: undefined };
                          }
                          if (previous.faceIdB === face.id) {
                            return { ...previous, faceMode: "explicit", faceIdB: undefined };
                          }
                          if (!previous.faceId) return { ...previous, faceMode: "explicit", faceId: face.id };
                          if (!previous.faceIdB && previous.faceId !== face.id) {
                            return { ...previous, faceMode: "explicit", faceIdB: face.id };
                          }
                          return { ...previous, faceMode: "explicit", faceId: face.id, faceIdB: undefined };
                        })
                      }
                    >
                      <img src={apiHref(face.imageUrl)} alt={uiLocale === "en" ? face.labelEn : face.labelHe} />
                      <strong>{uiLocale === "en" ? face.labelEn : face.labelHe}</strong>
                      <small>
                        {face.ageGroup} · {face.gender} · {face.ethnicity}
                      </small>
                    </button>
                  );
                })}
            </div>
          </>
        ) : null}
      </section>

      <details
        className="branding-section optional-disclosure adjustments-only"
        open={brandingOpen}
        onToggle={(event) => setBrandingOpen((event.currentTarget as HTMLDetailsElement).open)}
      >
        <summary>
          <span className="form-section-icon" aria-hidden>✦</span>
          <span><strong>{t("branding.heading")}</strong><small>{t("branding.summaryHelp")}</small></span>
          <span className="disclosure-status">
            {businessName || logoFile || brandTemplateId || templateLogoUrl ? t("branding.configured") : t("branding.optional")}
          </span>
        </summary>
        <div className="optional-disclosure-body">
        <div className="form-section-heading">
          <span className="form-section-icon" aria-hidden>✦</span>
          <div>
            <h2 className="branding-section-title">{t("branding.heading")}</h2>
            <p className="muted branding-hint">{t("branding.help")}</p>
          </div>
        </div>
        <BrandTemplatePanel
          locale={uiLocale}
          selectedId={brandTemplateId || null}
          branding={{ businessName, slogan, websiteUrl, primaryColor, secondaryColor }}
          creative={creative}
          durationSeconds={durationSeconds}
          platform={platform}
          logoFile={logoFile}
          onApply={applyBrandTemplate}
          onClear={() => {
            setBrandTemplateId("");
            setTemplateLogoUrl(null);
          }}
          onHydrateLogo={(template) => {
            if (!logoFile) setTemplateLogoUrl(template.logoUrl ?? null);
          }}
          onBrandingChange={(patch) => {
            if (patch.primaryColor !== undefined) setPrimaryColor(patch.primaryColor);
            if (patch.secondaryColor !== undefined) setSecondaryColor(patch.secondaryColor);
          }}
          onCreativeChange={setCreative}
          lockedCreativeKeys={lockedCreativeKeys}
        />
        <label>
          {t("branding.businessName")}
          <input
            value={businessName}
            onChange={(e) => setBusinessName(e.target.value)}
            placeholder={t("branding.businessPlaceholder")}
            maxLength={120}
          />
        </label>
        <label>
          {t("branding.slogan")}
          <input
            value={slogan}
            onChange={(e) => setSlogan(e.target.value)}
            placeholder={t("branding.sloganPlaceholder")}
            maxLength={200}
          />
        </label>
        <label>
          {t("branding.website")}
          <input
            type="url"
            value={websiteUrl}
            onChange={(e) => setWebsiteUrl(e.target.value)}
            placeholder="https://example.com"
            maxLength={300}
            inputMode="url"
          />
        </label>
        <div className="brand-template-colors">
          <label>
            {t("branding.primaryColor")}
            <span className="brand-color-input">
              <input
                type="color"
                value={normalizeHexColor(primaryColor) ?? "#C9A227"}
                onChange={(e) => setPrimaryColor(e.target.value.toUpperCase())}
              />
              <input
                value={primaryColor}
                onChange={(e) => setPrimaryColor(e.target.value)}
                placeholder="#C9A227"
                maxLength={7}
              />
            </span>
          </label>
          <label>
            {t("branding.secondaryColor")}
            <span className="brand-color-input">
              <input
                type="color"
                value={normalizeHexColor(secondaryColor) ?? "#0D1117"}
                onChange={(e) => setSecondaryColor(e.target.value.toUpperCase())}
              />
              <input
                value={secondaryColor}
                onChange={(e) => setSecondaryColor(e.target.value)}
                placeholder="#0D1117"
                maxLength={7}
              />
            </span>
          </label>
        </div>
        <small className="muted branding-colors-help">{t("branding.colorsHelp")}</small>
        <label className="file-row">
          {t("branding.logo")}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg"
            onChange={(e) => {
              setLogoFile(e.target.files?.[0] ?? null);
              if (e.target.files?.[0]) setTemplateLogoUrl(null);
            }}
          />
          <small className="muted">{t("branding.logoHelp")}</small>
        </label>
        <LogoPlacementFields
          locale={uiLocale === "en" ? "en" : "he"}
          creative={creative}
          disabled={busy}
          autoLabel={t("branding.logoPlacementDefault")}
          help={t("branding.logoPlacementHelp")}
          onChange={(key, value) => setCreativeField(key, value as never)}
        />
        {showBrandingPreview ? (
          <div
            className={`branding-preview branding-preview-${previewAspect === "16:9" ? "landscape" : "portrait"}`}
            style={previewBg ? { background: previewBg } : undefined}
            aria-live="polite"
            aria-label={t("branding.previewAria")}
          >
            <div className="branding-preview-inner">
              {previewLogoSrc ? (
                <img src={previewLogoSrc} alt={t("branding.logoAlt", { name: businessName || t("branding.businessName") })} className="branding-preview-logo" />
              ) : (
                <div className="branding-preview-logo-placeholder" aria-hidden />
              )}
              {businessName.trim() ? (
                <p className="branding-preview-name" style={{ color: previewFg }}>{businessName.trim()}</p>
              ) : null}
              {slogan.trim() ? (
                <p className="branding-preview-slogan" style={{ color: previewFg }}>{slogan.trim()}</p>
              ) : null}
              {websiteUrl.trim() ? (
                <p className="branding-preview-url" style={{ color: previewAccent }}>
                  {websiteUrl.trim().replace(/^https?:\/\//i, "")}
                </p>
              ) : null}
              <p className="branding-preview-credit">reelmino.com</p>
            </div>
          </div>
        ) : null}
        </div>
      </details>

      <details
        className="advanced-disclosure adjustments-only"
        open={advancedOpen}
        onToggle={(event) => setAdvancedOpen((event.currentTarget as HTMLDetailsElement).open)}
      >
        <summary>
          <span className="form-section-icon" aria-hidden>⚙</span>
          <span><strong>{t("advanced.heading")}</strong><small>{t("advanced.summaryHelp")}</small></span>
          <span className="disclosure-status">{t("common.optional")}</span>
        </summary>
        <div className="advanced-panel">
          <div className="advanced-presets-head">
            <div>
              <h3>{t("advanced.presetsHeading")}</h3>
              <p>{t("advanced.presetsHelp")}</p>
            </div>
          </div>
          <div className="advanced-presets preset-cards">
            <button
              type="button"
              onClick={() => {
                setCreative((previous) => ({
                  ...previous,
                  filmTemplate: "product_demo",
                  designStyle: "הדגמת מוצר",
                  communicationStyle: "משכנע",
                  pace: "אנרגטי",
                  karaokeCaptions: "on"
                }));
                setVideoGoal("product");
              }}
            >
              <strong>{t("advanced.presets.product.title")}</strong><small>{t("advanced.presets.product.help")}</small>
            </button>
            <button
              type="button"
              onClick={() => {
                setDurationSeconds(30);
                setPlatform("youtube");
                setCreative((previous) => ({
                  ...previous,
                  filmTemplate: "corporate_product",
                  designStyle: "סרט מוצר B2B",
                  communicationStyle: "מקצועי",
                  speechStyle: "חדשותי",
                  lowerThirds: "on"
                }));
              }}
            >
              <strong>{t("advanced.presets.b2b.title")}</strong><small>{t("advanced.presets.b2b.help")}</small>
            </button>
            <button
              type="button"
              onClick={() => setCreative((previous) => ({
                ...previous,
                filmTemplate: "testimonial",
                designStyle: "UGC אותנטי",
                communicationStyle: "סיפור אישי",
                speechStyle: "שיחתי"
              }))}
            >
              <strong>{t("advanced.presets.personal.title")}</strong><small>{t("advanced.presets.personal.help")}</small>
            </button>
            <button
              type="button"
              onClick={() => setCreative((previous) => ({
                ...previous,
                designStyle: "חדשות אולפן",
                communicationStyle: "חדשותי",
                location: "אולפן חדשות",
                lowerThirds: "on"
              }))}
            >
              <strong>{t("advanced.presets.news.title")}</strong><small>{t("advanced.presets.news.help")}</small>
            </button>
            <button
              type="button"
              onClick={() => {
                setDurationSeconds(30);
                setPlatform("instagram_reels");
                setCreative((previous) => ({
                  ...previous,
                  filmTemplate: "social_explainer",
                  designStyle: "סרטון הסברה",
                  communicationStyle: "הסברתי",
                  pace: "מהיר",
                  karaokeCaptions: "on"
                }));
              }}
            >
              <strong>{t("advanced.presets.social.title")}</strong><small>{t("advanced.presets.social.help")}</small>
            </button>
          </div>

          {advancedGroups.map((group) => (
            <details key={group.id} className="advanced-accordion" open={group.id === "format" || group.id === "script"}>
              <summary>
                <span><strong>{group.title}</strong><small>{group.description}</small></span>
                <span aria-hidden>⌄</span>
              </summary>
              <div className="advanced-grid">
                {group.id === "voice" && narrationMode === "none" ? (
                  <p className="muted accordion-note">{t("voice.noneHides")}</p>
                ) : (
                  group.fields.map((field) => {
                    if (group.id === "voice" && field.key === "voiceCharacter") {
                      return (
                        <div key={`${group.id}-${field.key}`} className="voice-field">
                          <span>
                            {field.labelHe}
                            {brandTemplateId ? <small className="origin-tag">{t("origin.brand")}</small> : null}
                            {lockedCreativeKeys.includes("voiceCharacter") ? (
                              <small className="origin-tag">{t("origin.project")}</small>
                            ) : null}
                          </span>
                          <VoicePicker
                            value={String(creative.voiceCharacter ?? "")}
                            language={String(creative.language ?? "he")}
                            disabled={busy}
                            onChange={(id) => setCreativeField("voiceCharacter", id)}
                          />
                        </div>
                      );
                    }
                    if (
                      group.id === "voice" &&
                      (field.key === "accent" || field.key === "speechStyle" || field.key === "speechSpeed") &&
                      !creative.voiceCharacter
                    ) {
                      return null;
                    }
                    return (
                      <label key={`${group.id}-${field.key}`}>
                        {field.labelHe}
                        {lockedCreativeKeys.includes(String(field.key)) ? (
                          <small className="origin-tag">{t("origin.project")}</small>
                        ) : brandTemplateId ? (
                          <small className="origin-tag">{t("origin.brand")}</small>
                        ) : null}
                        {field.kind === "number" ? (
                          <input
                            type="number"
                            min={field.min}
                            max={field.max}
                            step={field.step ?? 1}
                            value={creative[field.key] == null ? "" : String(creative[field.key])}
                            onChange={(event) => {
                              const raw = event.target.value;
                              setCreativeField(field.key, raw ? (Number(raw) as never) : "");
                            }}
                          />
                        ) : (
                          <select
                            value={String(creative[field.key] ?? "")}
                            onChange={(event) => setCreativeField(field.key, (event.target.value || "") as never)}
                          >
                            <option value="">{t("advanced.auto")}</option>
                            {(field.options ?? []).map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.labelHe}
                              </option>
                            ))}
                          </select>
                        )}
                      </label>
                    );
                  })
                )}
                {group.id === "voice" && (narrationMode === "lip_sync" || visualFiles.length > 0) ? (
                  <p className="muted accordion-note">
                    {t("voice.lipSyncLabel")} · {t("credits.lipSyncSurcharge", { extra: CREDIT_LIP_SYNC_SURCHARGE, total: CREDIT_NEW_VIDEO + CREDIT_LIP_SYNC_SURCHARGE })}
                  </p>
                ) : null}
              </div>
            </details>
          ))}
          {customCatalogFields.length ? (
            <details className="advanced-accordion">
              <summary>
                <span>
                  <strong>{customCatalogFields[0]?.sectionLabel ?? t("advanced.heading")}</strong>
                  <small>{t("advanced.hint")}</small>
                </span>
                <span aria-hidden>⌄</span>
              </summary>
              <div className="advanced-grid">
                {customCatalogFields.map((field) => (
                  <label key={field.id}>
                    {field.label}
                    {field.kind === "number" ? (
                      <input
                        type="number"
                        min={typeof field.config.min === "number" ? field.config.min : undefined}
                        max={typeof field.config.max === "number" ? field.config.max : undefined}
                        step={typeof field.config.step === "number" ? field.config.step : 1}
                        placeholder={field.placeholder}
                        value={catalogSelections[field.key] ?? ""}
                        onChange={(event) =>
                          setCatalogSelections((current) => ({
                            ...current,
                            [field.key]: event.target.value ? Number(event.target.value) : ""
                          }))
                        }
                      />
                    ) : (
                      <select
                        value={catalogSelections[field.key] ?? ""}
                        onChange={(event) =>
                          setCatalogSelections((current) => ({ ...current, [field.key]: event.target.value }))
                        }
                      >
                        <option value="">{t("advanced.auto")}</option>
                        {field.options.map((option) => (
                          <option key={option.id} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    )}
                    {field.helpText ? <small className="field-help">{field.helpText}</small> : null}
                  </label>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      </details>

      <div className="stage-actions create-actions">
        {error ? <p className="error-inline create-actions-error" role="alert">{error}</p> : null}
        <div className="creation-summary-metrics">
          <span><small>{t("summary.time")}</small><strong>{t("summary.minutes", { min: estimatedMinutesMin, max: estimatedMinutesMax })}</strong></span>
          <span className={requiredComplete === 1 ? "is-ready" : ""}>
            <small>{t("summary.status")}</small>
            <strong>{requiredComplete === 1 ? t("summary.ready") : t("summary.missing", { fields: requiredMissing.join(", ") })}</strong>
          </span>
        </div>
        <div className="creation-summary-actions">
          <button type="button" className="button-secondary" onClick={() => setDraftSavedAt(new Date())}>
            {t("summary.saveDraft")}
          </button>
          <details className="creation-summary-popover">
            <summary>{t("summary.preview")}</summary>
            <div>
              <strong>{title || t("summary.untitled")}</strong>
              <span>{videoGoal ? t(`goals.${videoGoal}`) : t("summary.noGoal")} · {t("common.secondsShort", { count: durationSeconds })} · {t(`platforms.${platform}`)}</span>
              <span>{targetAudience || t("summary.autoAudience")} · {moods.length ? moods.map((mood) => t(`moods.${mood}`)).join(", ") : t("summary.autoMood")}</span>
            </div>
          </details>
        <button
          type="button"
          className="primary"
          disabled={busy}
          aria-disabled={requiredComplete !== 1}
          onClick={() => void submit()}
        >
          {busy
            ? (isRemix ? t("summary.creatingRemix") : t("summary.creating"))
            : isRemix
              ? t("summary.createRemix")
              : approvalMode === "auto"
                ? t("summary.createAuto")
                : t("summary.create")}
          {!busy ? <span aria-hidden>{i18n.dir() === "rtl" ? "←" : "→"}</span> : null}
        </button>
        </div>
        <p className="field-help">
          {freeLeft > 0 ? t("credits.proposalUsesFree", { remaining: Math.max(0, freeLeft - 1) }) : t("credits.proposalUsesCredits", { count: creditCost || CREDIT_NEW_VIDEO })}
        </p>
      </div>
      </div>
      <aside className="create-inspire">
        <p className="eyebrow">{t("inspire.eyebrow")}</p>
        <CampaignPreview kind="coffee" caption={t("inspire.caption")} />
        <div className="suggestion">
          <strong>{t("inspire.title")}</strong>
          <p>{t("inspire.body")}</p>
        </div>
      </aside>
      </div>
    </div>
  );
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}