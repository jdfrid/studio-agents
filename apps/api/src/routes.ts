import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  StageNameSchema,
  CreateRunRequestSchema,
  CheckoutRequestSchema,
  CreativeActivePatchSchema,
  CreativeFieldCreateSchema,
  CreativeFieldUpdateSchema,
  CreativeOptionCreateSchema,
  CreativeOptionUpdateSchema,
  CreativeReorderSchema,
  BrandTemplateWriteSchema,
  applyBrandTemplateToBrief,
  briefRequestsLipSync,
  ContactRequestSchema,
  type BriefInput
} from "@studio/shared";
import {
  approveStage,
  alignDubbingToVisual,
  applyVisualCorrectionsToRun,
  createArtifactsRepo,
  createProvidersRepo,
  createRun,
  deleteRun,
  getQueueStats,
  getRun,
  getRunCostLedger,
  getRunsLogMatrix,
  reusableGcsPathsForRun,
  rerunStage,
  updateStageOutput,
  uploadStageArtifact
} from "@studio/orchestrator";
import {
  createBrandTemplateRow,
  createCreativeField,
  createCreativeOption,
  deleteBrandTemplateRow,
  deleteCreativeField,
  deleteCreativeOption,
  getAdminCreativeCatalog,
  getBrandTemplateRow,
  getCreativeCatalog,
  listBrandTemplateRows,
  prisma,
  reorderCreativeFields,
  reorderCreativeOptions,
  setCreativeFieldActive,
  setCreativeOptionActive,
  toBrandTemplateView,
  updateBrandTemplateRow,
  updateCreativeField,
  updateCreativeOption
} from "@studio/infra-prisma";
import { checkGeminiCapabilities, ContentModerationError, findLoadedFace, geminiModels, geminiSynthesizeSpeech, gcsClient, loadFacesBank, readFaceImage } from "@studio/providers";
import {
  buildProductionCostConfig,
  estimateRunCost,
  geminiVoiceNameFromCreative,
  getRenderProfile,
  listRenderProfiles,
  productionBlockedNotice,
  profileToProductionCostConfig,
  resolveRenderProfile
} from "@studio/shared";
import {
  registerAuthRoutes,
  requireAuth,
  requireAdmin,
  authPlugin,
  mailConfigured,
  sendContactInquiryEmail,
  adminCreateUser,
  hashPassword,
  UserEmailTakenError
} from "@studio/auth";
import {
  assertCanStartRun,
  quoteNewRun,
  createCheckout,
  getBillingStatus,
  isCheckoutEnabled,
  isCheckoutPlanEnabled,
  handleCreemWebhook,
  verifyCreemSignature,
  getAdminDashboard,
  getAdminUsers,
  getAdminOperationalMetrics,
  getAdminUserPnl,
  getAdminCustomers,
  getAdminCustomerDetail,
  adminAdjustCredits,
  updateAdminUser,
  deleteAdminUser,
  AdminUserEmailTakenError,
  InsufficientCreditsError,
  CreemCreditsError,
  reverseCreemDebitForRun,
  getPlatformSettings,
  updatePlatformSettings
} from "@studio/billing";
import {
  PlatformSettingsPatchSchema,
  AdminUserCreateSchema,
  AdminUserUpdateSchema,
  resolveRunDurationSeconds
} from "@studio/shared";
import {
  capacityRequirementsForRun,
  checkServiceCapacity,
  clearServiceCapacityCache,
  getProviderInventory,
  officialBillingUrl,
  pollProviderMonitors,
  providerNameHe
} from "@studio/providers";
import { predictRenderProfileId } from "@studio/shared";
import { notifyProductionBlocked } from "./productionBlockNotice.js";
import { getAdminServicesOverview } from "./servicesOverview.js";
import { getAdminServiceStatus } from "./serviceStatus.js";
import { registerVendorMonitorRoutes } from "./vendorMonitor.js";
import { registerMediaProxy } from "./mediaProxy.js";
import { registerDistributionRoutes } from "./distributionRoutes.js";
import { registerAutomationRoutes } from "./automationRoutes.js";
import { consumeRateLimit } from "./rateLimit.js";
import { brandTemplateModerationParts, briefModerationParts, changedStrings, screenOrReject } from "./moderation.js";
import { createHash } from "node:crypto";

const mobileRateBuckets = new Map<string, { count: number; resetAt: number }>();

function mobileAdminRateLimit() {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.url.startsWith("/auth/mobile") && !request.url.startsWith("/admin")) return;
    const now = Date.now();
    const key = `${request.ip}:${request.url.startsWith("/auth/mobile") ? "auth" : "admin"}`;
    const limit = request.url.startsWith("/auth/mobile") ? 12 : 120;
    const current = mobileRateBuckets.get(key);
    if (!current || current.resetAt <= now) {
      mobileRateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
      return;
    }
    current.count += 1;
    if (current.count > limit) {
      reply.header("retry-after", Math.ceil((current.resetAt - now) / 1000));
      return reply.code(429).send({ error: "rate_limited" });
    }
  };
}

async function assertRunOwner(runId: string, userId: string, role?: "USER" | "ADMIN") {
  const run = await prisma.projectRun.findUnique({ where: { id: runId } });
  if (!run) return null;
  if (role === "ADMIN") return run;
  if (run.userId && run.userId !== userId) return null;
  return run;
}

async function tenantIdForUser(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { tenantId: true } });
  return user?.tenantId ?? null;
}

function parseLogoDataUrl(dataUrl?: string | null): { body: Buffer; mimeType: string } | null {
  const raw = dataUrl?.trim();
  if (!raw?.startsWith("data:")) return null;
  const match = raw.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  const mimeType = match[1] || "image/png";
  const body = Buffer.from(match[2]!, "base64");
  if (!body.length || body.length > 5 * 1024 * 1024) return null;
  if (!mimeType.startsWith("image/")) return null;
  return { body, mimeType };
}

async function uploadBrandLogo(tenantId: string, templateId: string, dataUrl: string, name?: string | null) {
  const parsed = parseLogoDataUrl(dataUrl);
  if (!parsed) return null;
  const ext = parsed.mimeType.includes("jpeg") || parsed.mimeType.includes("jpg")
    ? ".jpg"
    : parsed.mimeType.includes("webp")
      ? ".webp"
      : parsed.mimeType.includes("svg")
        ? ".svg"
        : ".png";
  const gcsPath = `tenants/${tenantId}/brand-templates/${templateId}/logo${ext}`;
  await gcsClient().upload({ gcsPath, body: parsed.body, mimeType: parsed.mimeType });
  return { gcsPath, mimeType: parsed.mimeType, name: name?.trim() || `logo${ext}` };
}

async function signedBrandLogoUrl(gcsPath?: string | null): Promise<string | null> {
  if (!gcsPath) return null;
  try {
    return await gcsClient().signedUrl(gcsPath, 3600);
  } catch {
    return null;
  }
}

async function hydrateBriefWithBrandTemplate(userId: string, brief: BriefInput): Promise<BriefInput> {
  const templateId = brief.brandTemplateId?.trim();
  if (!templateId) return brief;
  const tenantId = await tenantIdForUser(userId);
  if (!tenantId) return brief;
  const row = await getBrandTemplateRow(tenantId, templateId);
  if (!row) return brief;
  return applyBrandTemplateToBrief(brief, toBrandTemplateView(row), { applyVariation: false });
}

async function auditAdmin(
  userId: string,
  action: string,
  entity: string,
  entityId?: string,
  metadata: Record<string, unknown> = {}
) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { tenantId: true } });
  if (!user) return;
  await prisma.auditLog.create({
    data: {
      tenantId: user.tenantId,
      action,
      entity,
      entityId,
      metadata: { actorUserId: userId, ...metadata }
    }
  });
}

/** Re-screen the brief that drives a gallery re-run before the worker calls a model. */
async function screenStoredBrief(
  reply: FastifyReply,
  log: FastifyBaseLogger,
  userId: string,
  runId: string
) {
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, select: { brief: true } });
  if (!run) {
    reply.code(404);
    return { ok: false as const, error: "not_found", code: "not_found" };
  }
  return screenOrReject(reply, log, {
    userId,
    source: "rerun",
    entityId: runId,
    parts: briefModerationParts(run.brief as BriefInput),
    fallbackPrompt: "video generation"
  });
}

export async function registerRoutes(app: FastifyInstance) {
  await authPlugin(app);
  app.addHook("onRequest", mobileAdminRateLimit());
  await registerAuthRoutes(app);
  await registerDistributionRoutes(app);
  await registerAutomationRoutes(app);

  app.get("/health", async () => ({ ok: true }));
  await registerVendorMonitorRoutes(app);
  registerMediaProxy(app);
  app.get("/config/creative-catalog", async (request) => {
    const { locale } = z.object({ locale: z.enum(["he", "en"]).default("en") }).parse(request.query);
    return { locale, fields: await getCreativeCatalog(locale) };
  });

  app.get("/config/faces-bank", async () => {
    const bank = loadFacesBank();
    return {
      dir: "assets/faces-bank",
      imageConstraints: bank.manifest.imageConstraints,
      faces: bank.faces
        .filter((face) => face.available)
        .map((face) => ({
          id: face.id,
          ageGroup: face.ageGroup,
          gender: face.gender,
          ethnicity: face.ethnicity,
          religion: face.religion,
          style: face.style,
          tags: face.tags,
          labelHe: face.labelHe,
          labelEn: face.labelEn,
          mimeType: face.mimeType,
          imageUrl: `/config/faces-bank/${encodeURIComponent(face.id)}/image`
        }))
    };
  });

  app.get("/config/faces-bank/:id/image", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(2).max(80) }).parse(request.params);
    const face = findLoadedFace(id);
    if (!face?.available) {
      reply.code(404);
      return { error: "face_not_found" };
    }
    const image = readFaceImage(face);
    if (!image) {
      reply.code(404);
      return { error: "face_not_found" };
    }
    reply.header("content-type", image.mimeType);
    reply.header("cache-control", "public, max-age=3600");
    return reply.send(image.body);
  });

  // Browser ping uses GET — real webhooks are POST with signature.
  app.get("/billing/webhooks/creem", async () => ({
    ok: true,
    service: "creem-webhook",
    method: "POST required for events"
  }));

  app.post("/billing/webhooks/creem", { config: { rawBody: true } }, async (request, reply) => {
    const raw = (request as { rawBody?: string }).rawBody ?? JSON.stringify(request.body);
    const sig = request.headers["creem-signature"] as string | undefined;
    if (!verifyCreemSignature(raw, sig)) {
      reply.code(401);
      return { error: "invalid_signature" };
    }
    const event = JSON.parse(raw) as { eventType?: string; object?: unknown };
    await handleCreemWebhook(event);
    return { ok: true };
  });

  app.post("/contact", async (request, reply) => {
    const ip = request.ip || "unknown";
    if (!consumeRateLimit(`contact:${ip}`, 5, 60 * 60 * 1000)) {
      reply.code(429);
      return { error: "rate_limited", message: "Too many messages. Try again later." };
    }
    const body = ContactRequestSchema.parse(request.body);
    if (body.companyWebsite?.trim()) {
      return { ok: true };
    }
    const emailKey = body.email.trim().toLowerCase();
    if (!consumeRateLimit(`contact:email:${emailKey}`, 5, 60 * 60 * 1000)) {
      reply.code(429);
      return { error: "rate_limited", message: "Too many messages. Try again later." };
    }
    const ipHash = createHash("sha256").update(`${ip}:${process.env.JWT_SECRET ?? "local"}`).digest("hex").slice(0, 32);
    await prisma.contactInquiry.create({
      data: {
        name: body.name,
        email: body.email,
        subject: body.subject,
        message: body.message,
        locale: body.locale ?? "en",
        ipHash
      }
    });
    request.log.info({ subject: body.subject, locale: body.locale ?? "en" }, "contact inquiry received");
    if (mailConfigured()) {
      try {
        await sendContactInquiryEmail({
          name: body.name,
          email: body.email,
          subject: body.subject,
          message: body.message,
          locale: body.locale
        });
      } catch (err) {
        request.log.error({ err }, "contact email failed");
        reply.code(502);
        return { error: "mail_failed", message: "Could not deliver the message. Try again later." };
      }
    } else {
      request.log.warn("contact inquiry stored without email delivery (mail not configured)");
    }
    return { ok: true };
  });

  app.register(async (userRoutes) => {
    userRoutes.addHook("preHandler", requireAuth());

    userRoutes.get("/billing/status", async (request) => {
      return getBillingStatus(request.user!.sub);
    });

    userRoutes.post("/billing/checkout", async (request, reply) => {
      const body = CheckoutRequestSchema.parse(request.body);
      const user = await prisma.user.findUnique({ where: { id: request.user!.sub } });
      if (!user) {
        reply.code(404);
        return { error: "not_found" };
      }
      if (!isCheckoutPlanEnabled(body.plan)) {
        reply.code(503);
        return {
          error: isCheckoutEnabled() ? "plan_unavailable" : "payments_paused",
          message: isCheckoutEnabled()
            ? "This plan is not available for checkout yet. Choose another plan or contact us to add credits."
            : "Online payments are paused. Contact us to add credits."
        };
      }
      try {
        const url = await createCheckout(user.id, user.email, body.plan);
        return { checkoutUrl: url };
      } catch (err) {
        request.log.error({ err, plan: body.plan, locale: body.locale, userId: user.id }, "checkout failed");
        reply.code(502);
        return {
          error: "checkout_failed",
          message: "Checkout could not be opened. Contact us to add credits."
        };
      }
    });

    userRoutes.get("/brand-templates", async (request, reply) => {
      const tenantId = await tenantIdForUser(request.user!.sub);
      if (!tenantId) {
        reply.code(404);
        return { error: "not_found" };
      }
      const rows = await listBrandTemplateRows(tenantId);
      return {
        templates: await Promise.all(
          rows.map(async (row) => toBrandTemplateView(row, await signedBrandLogoUrl(row.logoGcsPath)))
        )
      };
    });

    userRoutes.post("/brand-templates", async (request, reply) => {
      const tenantId = await tenantIdForUser(request.user!.sub);
      if (!tenantId) {
        reply.code(404);
        return { error: "not_found" };
      }
      const body = BrandTemplateWriteSchema.parse(request.body);
      const screened = await screenOrReject(reply, request.log, {
        userId: request.user!.sub,
        source: "brand_template",
        parts: brandTemplateModerationParts(body)
      });
      if (!screened.ok) return { error: screened.error, code: screened.code };
      const created = await createBrandTemplateRow(tenantId, body);
      let logo = null;
      if (body.logoDataUrl) {
        try {
          logo = await uploadBrandLogo(tenantId, created.id, body.logoDataUrl, body.logoName);
        } catch (error) {
          request.log.warn({ err: error }, "brand template logo upload failed");
        }
        if (logo) {
          const updated = await updateBrandTemplateRow(tenantId, created.id, body, logo);
          reply.code(201);
          return {
            template: toBrandTemplateView(updated ?? created, await signedBrandLogoUrl(logo.gcsPath))
          };
        }
      }
      reply.code(201);
      return { template: toBrandTemplateView(created, null) };
    });

    userRoutes.put("/brand-templates/:id", async (request, reply) => {
      const tenantId = await tenantIdForUser(request.user!.sub);
      if (!tenantId) {
        reply.code(404);
        return { error: "not_found" };
      }
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const body = BrandTemplateWriteSchema.parse(request.body);
      const screened = await screenOrReject(reply, request.log, {
        userId: request.user!.sub,
        source: "brand_template",
        entityId: id,
        parts: brandTemplateModerationParts(body)
      });
      if (!screened.ok) return { error: screened.error, code: screened.code };
      let logo: { gcsPath: string; mimeType: string; name: string } | null | "clear" = body.clearLogo
        ? "clear"
        : null;
      if (body.logoDataUrl && logo !== "clear") {
        try {
          logo = await uploadBrandLogo(tenantId, id, body.logoDataUrl, body.logoName);
        } catch (error) {
          request.log.warn({ err: error }, "brand template logo upload failed");
          logo = null;
        }
      }
      const updated = await updateBrandTemplateRow(tenantId, id, body, logo);
      if (!updated) {
        reply.code(404);
        return { error: "not_found" };
      }
      return { template: toBrandTemplateView(updated, await signedBrandLogoUrl(updated.logoGcsPath)) };
    });

    userRoutes.post("/tts/preview", async (request, reply) => {
      const body = z
        .object({
          voiceCharacter: z.string().max(80).optional(),
          language: z.string().min(2).max(10).default("he"),
          text: z.string().max(200).optional()
        })
        .parse(request.body ?? {});
      const tenantId = await tenantIdForUser(request.user!.sub);
      if (!tenantId) {
        reply.code(404);
        return { error: "not_found" };
      }
      const provider = await createProvidersRepo(tenantId).primary("GEMINI");
      if (!provider) {
        reply.code(503);
        return { error: "tts_unavailable" };
      }
      const sample =
        body.text?.trim() ||
        (body.language.toLowerCase().startsWith("he")
          ? "שלום, כך נשמע הקול בסרטון."
          : "Hello, this is how the voice will sound.");
      const screened = await screenOrReject(reply, request.log, {
        userId: request.user!.sub,
        source: "tts_preview",
        parts: [sample]
      });
      if (!screened.ok) return { error: screened.error, code: screened.code };
      try {
        const audio = await geminiSynthesizeSpeech(provider, {
          text: sample,
          language: body.language,
          voiceName: geminiVoiceNameFromCreative({
            voiceCharacter: body.voiceCharacter,
            language: body.language
          })
        });
        return { mimeType: audio.mimeType, audioBase64: audio.body.toString("base64") };
      } catch (error) {
        request.log.warn({ err: error }, "tts preview failed");
        reply.code(502);
        return { error: "tts_preview_failed" };
      }
    });

    userRoutes.delete("/brand-templates/:id", async (request, reply) => {
      const tenantId = await tenantIdForUser(request.user!.sub);
      if (!tenantId) {
        reply.code(404);
        return { error: "not_found" };
      }
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const ok = await deleteBrandTemplateRow(tenantId, id);
      if (!ok) {
        reply.code(404);
        return { error: "not_found" };
      }
      return { ok: true };
    });

    userRoutes.post("/runs", async (request, reply) => {
      const body = CreateRunRequestSchema.parse(request.body);
      const userId = request.user!.sub;
      const preferLipSync = briefRequestsLipSync(body.brief);
      const quote = await quoteNewRun(userId, { preferLipSync });
      try {
        await assertCanStartRun(userId, quote.cost);
      } catch (err) {
        if (err instanceof InsufficientCreditsError) {
          reply.code(402);
          return { error: err.message, code: "insufficient_credits" };
        }
        throw err;
      }
      let incomingBrief = body.brief;
      incomingBrief = {
        ...incomingBrief,
        durationSeconds: resolveRunDurationSeconds(incomingBrief.durationSeconds, request.user?.role)
      };
      const predictedProfile = predictRenderProfileId({
        preferLipSync,
        briefRenderProfile: resolveRenderProfile().id,
        falAvailable: Boolean(process.env.FAL_API_KEY?.trim())
      });
      const capacity = await checkServiceCapacity(
        capacityRequirementsForRun(predictedProfile, incomingBrief.durationSeconds ?? 30)
      ).catch(() => ({ ok: true, blocked: [] }));
      if (!capacity.ok) {
        const block = capacity.blocked[0];
        request.log.warn({ blocked: capacity.blocked, profile: predictedProfile }, "run blocked: provider capacity");
        const reason = block?.reason ?? "not_configured";
        const profile = getRenderProfile(predictedProfile);
        const notice = productionBlockedNotice({
          modelLabel: profile.labelHe || profile.label,
          providerName: providerNameHe(block?.provider ?? ""),
          reason,
          adminUrl: process.env.ADMIN_URL
        });
        if (block) {
          void notifyProductionBlocked({
            profileId: predictedProfile,
            provider: block.provider,
            reason: block.reason
          }).catch((err) => request.log.warn({ err }, "production block email failed"));
        }
        reply.code(503);
        return {
          error: "service_unavailable",
          code: "service_unavailable",
          message: notice.customerHe,
          details: { reason, provider: block?.provider ?? "", profile: predictedProfile }
        };
      }
      if (body.parentRunId) {
        const allowedPaths = await reusableGcsPathsForRun(body.parentRunId, userId);
        if (!allowedPaths) {
          reply.code(404);
          return { error: "parent_run_not_found" };
        }
        const unknownAttachment = (incomingBrief.attachments ?? []).find(
          (attachment) => attachment.gcsPath && !allowedPaths.has(attachment.gcsPath)
        );
        if (unknownAttachment) {
          reply.code(400);
          return { error: "attachment_not_reusable" };
        }
        incomingBrief = {
          ...incomingBrief,
          attachments: (incomingBrief.attachments ?? []).map((attachment) =>
            attachment.gcsPath ? { ...attachment, dataUrl: undefined } : attachment
          )
        };
      } else {
        incomingBrief = {
          ...incomingBrief,
          attachments: (incomingBrief.attachments ?? []).map(({ gcsPath: _gcsPath, ...attachment }) => attachment)
        };
      }
      // Render profile is admin-controlled (platform default); ignore client override.
      const brief = await hydrateBriefWithBrandTemplate(userId, {
        ...incomingBrief,
        budgetMode: true,
        renderProfile: resolveRenderProfile().id
      });
      const screened = await screenOrReject(reply, request.log, {
        userId,
        source: "run_create",
        parts: briefModerationParts(brief),
        fallbackPrompt: "video generation"
      });
      if (!screened.ok) return { error: screened.error, code: screened.code };
      try {
        const view = await createRun({
          brief,
          userId,
          creditCost: quote.cost,
          useGoodwill: quote.useGoodwill,
          paidCost: quote.paidCost,
          parentRunId: body.parentRunId,
          moderationId: screened.moderationId
        });
        reply.code(201);
        return view;
      } catch (err) {
        if (err instanceof InsufficientCreditsError) {
          reply.code(402);
          return { error: err.message, code: "insufficient_credits" };
        }
        if (err instanceof CreemCreditsError) {
          request.log.error({ err }, "creem generation debit failed");
          reply.code(503);
          return {
            error: "generation_credits_unavailable",
            code: "generation_credits_unavailable",
            message: err.message
          };
        }
        throw err;
      }
    });

    userRoutes.get("/runs", async (request) => {
      const rows = await prisma.projectRun.findMany({
        where: { userId: request.user!.sub, automationJobId: null },
        orderBy: { updatedAt: "desc" },
        take: 100
      });
      return rows.map((r) => ({
        id: r.id,
        status: r.status,
        currentStage: r.currentStage,
        title: (r.brief as { title?: string })?.title ?? "(ללא כותרת)",
        updatedAt: r.updatedAt.toISOString(),
        failureFreeVideoGranted: r.failureFreeVideoGranted
      }));
    });

    userRoutes.get("/runs/:id", async (request, reply) => {
      const { id } = z.object({ id: z.string() }).parse(request.params);
      const view = await getRun(id, request.user!.sub);
      if (!view) {
        reply.code(404);
        return { error: "not_found" };
      }
      return view;
    });

    userRoutes.delete("/runs/:id", async (request, reply) => {
      const { id } = z.object({ id: z.string() }).parse(request.params);
      const ok = await deleteRun(id, request.user!.sub);
      if (!ok) {
        reply.code(404);
        return { error: "not_found" };
      }
      return { ok: true };
    });

    userRoutes.post("/runs/:id/stages/:stage/approve", async (request, reply) => {
      const { id, stage } = z.object({ id: z.string(), stage: StageNameSchema }).parse(request.params);
      if (!(await assertRunOwner(id, request.user!.sub, request.user!.role))) {
        reply.code(404);
        return { error: "not_found" };
      }
      const view = await approveStage(id, stage);
      if (!view) {
        reply.code(404);
        return { error: "not_found" };
      }
      return view;
    });

    userRoutes.post("/runs/:id/stages/:stage/rerun", async (request, reply) => {
      const { id, stage } = z.object({ id: z.string(), stage: StageNameSchema }).parse(request.params);
      if (!(await assertRunOwner(id, request.user!.sub, request.user!.role))) {
        reply.code(404);
        return { error: "not_found" };
      }
      const screened = await screenStoredBrief(reply, request.log, request.user!.sub, id);
      if (!screened.ok) return { error: screened.error, code: screened.code };
      const view = await rerunStage(id, stage);
      if (!view) {
        reply.code(404);
        return { error: "not_found" };
      }
      return view;
    });

    userRoutes.patch("/runs/:id/stages/:stage/output", async (request, reply) => {
      const { id, stage } = z.object({ id: z.string(), stage: StageNameSchema }).parse(request.params);
      if (!(await assertRunOwner(id, request.user!.sub, request.user!.role))) {
        reply.code(404);
        return { error: "not_found" };
      }
      const current = await getRun(id);
      const screened = await screenOrReject(reply, request.log, {
        userId: request.user!.sub,
        source: "stage_output",
        entityId: id,
        parts: changedStrings(current?.stages.find((s) => s.stage === stage)?.output ?? null, request.body)
      });
      if (!screened.ok) return { error: screened.error, code: screened.code };
      try {
        const view = await updateStageOutput(id, stage, request.body);
        if (!view) {
          reply.code(404);
          return { error: "not_found" };
        }
        return view;
      } catch (error) {
        reply.code(400);
        return { error: (error as Error).message };
      }
    });

    userRoutes.post("/runs/:id/stages/:stage/artifacts", async (request, reply) => {
      const { id, stage } = z.object({ id: z.string(), stage: StageNameSchema }).parse(request.params);
      if (!(await assertRunOwner(id, request.user!.sub, request.user!.role))) {
        reply.code(404);
        return { error: "not_found" };
      }
      const body = z
        .object({
          kind: z.string().min(1),
          filename: z.string().min(1),
          mimeType: z.string().min(1),
          base64: z.string().min(1),
          attach: z.discriminatedUnion("type", [
            z.object({ type: z.literal("voice"), sceneId: z.string() }),
            z.object({ type: z.literal("music") }),
            z.object({
              type: z.enum(["referenceFrame", "firstFrame", "lastFrame", "background"]),
              sceneId: z.string()
            }),
            z.object({ type: z.literal("visualAnchor"), sceneId: z.string().optional() }),
            z.object({ type: z.literal("sceneClip"), sceneId: z.string() }),
            z.object({ type: z.literal("final") })
          ])
        })
        .parse(request.body);
      try {
        const view = await uploadStageArtifact(id, stage, {
          kind: body.kind,
          filename: body.filename,
          mimeType: body.mimeType,
          body: Buffer.from(body.base64, "base64"),
          attach: body.attach
        });
        if (!view) {
          reply.code(404);
          return { error: "not_found" };
        }
        return view;
      } catch (error) {
        reply.code(400);
        return { error: (error as Error).message };
      }
    });

    userRoutes.post("/runs/:id/visual-corrections", async (request, reply) => {
      const { id } = z.object({ id: z.string() }).parse(request.params);
      const body = request.body as { rerunFrom?: "asset" | "render" | null };
      const run = await assertRunOwner(id, request.user!.sub, request.user!.role);
      if (!run) {
        reply.code(404);
        return { error: "not_found" };
      }
      const correctionText = request.body as {
        characterBible?: unknown;
        corrections?: unknown;
        sceneOverrides?: Array<{ visualNotes?: unknown }>;
      } | null;
      const screened = await screenOrReject(reply, request.log, {
        userId: request.user!.sub,
        source: "visual_corrections",
        entityId: id,
        parts: [
          correctionText?.characterBible,
          correctionText?.corrections,
          ...(Array.isArray(correctionText?.sceneOverrides)
            ? correctionText.sceneOverrides.map((o) => o?.visualNotes)
            : [])
        ].map((v) => (typeof v === "string" ? v : null)),
        fallbackPrompt: "video generation"
      });
      if (!screened.ok) return { error: screened.error, code: screened.code };
      const { chargeCorrectionCredits, correctionCreditCostForRun } = await import("@studio/billing");
      const cost = await correctionCreditCostForRun(id, run.status, body?.rerunFrom);
      // Pre-check balance so we don't start a rerun the user can't pay for.
      if (cost > 0) {
        try {
          await chargeCorrectionCredits(request.user!.sub, id, body?.rerunFrom, {
            moderationId: screened.moderationId
          });
        } catch (err) {
          if (err instanceof InsufficientCreditsError) {
            reply.code(402);
            return { error: err.message, code: "insufficient_credits", creditCost: cost };
          }
          if (err instanceof CreemCreditsError) {
            request.log.error({ err }, "creem generation debit failed");
            reply.code(503);
            return {
              error: "generation_credits_unavailable",
              code: "generation_credits_unavailable",
              message: err.message,
              creditCost: cost
            };
          }
          throw err;
        }
      }
      try {
        const view = await applyVisualCorrectionsToRun(id, request.body, request.user!.sub);
        if (!view) {
          reply.code(404);
          return { error: "not_found" };
        }
        return view;
      } catch (error) {
        // Best-effort refund if apply failed after charge.
        if (cost > 0) {
          const { grantCredits } = await import("@studio/billing");
          await reverseCreemDebitForRun(id, "CORRECTION").catch(() => undefined);
          await grantCredits(request.user!.sub, cost, "REFUND", {
            runId: id,
            reason: "visual_correction_failed",
            error: (error as Error).message
          }).catch(() => undefined);
        }
        reply.code(400);
        return { error: (error as Error).message };
      }
    });

    userRoutes.post("/runs/:id/align-dubbing-to-visual", async (request, reply) => {
      const { id } = z.object({ id: z.string() }).parse(request.params);
      if (!(await assertRunOwner(id, request.user!.sub, request.user!.role))) {
        reply.code(404);
        return { error: "not_found" };
      }
      try {
        const view = await alignDubbingToVisual(id);
        if (!view) {
          reply.code(404);
          return { error: "not_found" };
        }
        return view;
      } catch (error) {
        if (error instanceof ContentModerationError) {
          reply.code(error.code === "prompt_rejected" ? 400 : 503);
          return { error: error.code, code: error.code };
        }
        reply.code(400);
        return { error: (error as Error).message };
      }
    });

    userRoutes.post("/runs/:id/scenes/:sceneId/regenerate-visual", async (request, reply) => {
      const { id, sceneId } = z.object({ id: z.string(), sceneId: z.string() }).parse(request.params);
      if (!(await assertRunOwner(id, request.user!.sub, request.user!.role))) {
        reply.code(404);
        return { error: "not_found" };
      }
      const screened = await screenStoredBrief(reply, request.log, request.user!.sub, id);
      if (!screened.ok) return { error: screened.error, code: screened.code };
      const view = await rerunStage(id, "asset");
      if (!view) {
        reply.code(404);
        return { error: "not_found" };
      }
      return { ...view, regeneratedSceneId: sceneId, rerunStage: "asset" };
    });

    userRoutes.post("/runs/:id/scenes/:sceneId/regenerate-video", async (request, reply) => {
      const { id, sceneId } = z.object({ id: z.string(), sceneId: z.string() }).parse(request.params);
      if (!(await assertRunOwner(id, request.user!.sub, request.user!.role))) {
        reply.code(404);
        return { error: "not_found" };
      }
      const screened = await screenStoredBrief(reply, request.log, request.user!.sub, id);
      if (!screened.ok) return { error: screened.error, code: screened.code };
      const view = await rerunStage(id, "render");
      if (!view) {
        reply.code(404);
        return { error: "not_found" };
      }
      return { ...view, regeneratedSceneId: sceneId, rerunStage: "render" };
    });

    userRoutes.get("/runs/:id/artifacts", async (request, reply) => {
      const { id } = z.object({ id: z.string() }).parse(request.params);
      if (!(await assertRunOwner(id, request.user!.sub, request.user!.role))) {
        reply.code(404);
        return { error: "not_found" };
      }
      const repo = createArtifactsRepo();
      void reply;
      return repo.list(id);
    });

    userRoutes.get("/artifacts/:id/signed-url", async (request, reply) => {
      const { id } = z.object({ id: z.string() }).parse(request.params);
      const query = z
        .object({
          download: z.enum(["1", "true"]).optional(),
          filename: z.string().max(180).optional()
        })
        .parse(request.query);
      const artifact = await prisma.artifact.findUnique({ where: { id }, include: { run: true } });
      const isAdmin = request.user!.role === "ADMIN";
      if (!artifact || (!isAdmin && (!artifact.run.userId || artifact.run.userId !== request.user!.sub))) {
        reply.code(404);
        return { error: "not_found" };
      }
      const filename = String(query.filename ?? "video.mp4")
        .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, "_")
        .slice(0, 180) || "video.mp4";
      const url = await gcsClient().signedUrl(
        artifact.gcsPath,
        3600,
        query.download ? { downloadFilename: filename || "video.mp4" } : undefined
      );
      return { url };
    });
  });

  app.register(
    async (adminRoutes) => {
      adminRoutes.addHook("preHandler", requireAdmin());

      adminRoutes.get("/health/queues", async () => {
        const queues = await getQueueStats();
        return { ok: true, queues };
      });

      adminRoutes.get("/gemini/capabilities", async () => {
        const tenant = await prisma.tenant.findFirst({
          where: { slug: process.env.DEFAULT_TENANT_SLUG ?? "demo" }
        });
        const provider = tenant ? await createProvidersRepo(tenant.id).primary("GEMINI") : null;
        return checkGeminiCapabilities(provider);
      });

      adminRoutes.get("/config/render-profiles", async () => {
        const tenant = await prisma.tenant.findFirst({
          where: { slug: process.env.DEFAULT_TENANT_SLUG ?? "demo" }
        });
        const provider = tenant ? await createProvidersRepo(tenant.id).primary("GEMINI") : null;
        const videoModel = geminiModels(provider).video;
        const baseConfig = buildProductionCostConfig(videoModel);
        const defaultProfile = resolveRenderProfile();
        return {
          defaultProfileId: defaultProfile.id,
          profiles: listRenderProfiles().map((profile) => ({
            id: profile.id,
            label: profile.label,
            provider: profile.provider,
            strategy: profile.strategy,
            capabilities: profile.capabilities,
            estimate30sBudget: estimateRunCost(
              { budgetMode: true, durationSeconds: 30 },
              profileToProductionCostConfig(profile, baseConfig)
            )
          }))
        };
      });

      adminRoutes.get("/config/cost", async () => {
        const tenant = await prisma.tenant.findFirst({
          where: { slug: process.env.DEFAULT_TENANT_SLUG ?? "demo" }
        });
        const provider = tenant ? await createProvidersRepo(tenant.id).primary("GEMINI") : null;
        const videoModel = geminiModels(provider).video;
        const config = buildProductionCostConfig(videoModel);
        return {
          config,
          examples: {
            budget30s: estimateRunCost({ budgetMode: true, durationSeconds: 30 }, config),
            normal30s: estimateRunCost({ budgetMode: false, durationSeconds: 30 }, config)
          }
        };
      });

      adminRoutes.get("/runs/log-matrix", async () => getRunsLogMatrix(100));

      adminRoutes.get("/runs", async () => {
        const rows = await prisma.projectRun.findMany({
          include: { stages: true, user: true },
          orderBy: { updatedAt: "desc" },
          take: 100
        });
        return rows.map((r) => ({
          id: r.id,
          status: r.status,
          currentStage: r.currentStage,
          title: (r.brief as { title?: string })?.title ?? "(untitled)",
          renderProfile: (r.brief as { renderProfile?: string })?.renderProfile ?? null,
          userEmail: r.user?.email ?? null,
          updatedAt: r.updatedAt.toISOString()
        }));
      });

      adminRoutes.get("/runs/:id", async (request, reply) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        const view = await getRun(id);
        if (!view) {
          reply.code(404);
          return { error: "not_found" };
        }
        const ledger = await getRunCostLedger(id);
        return { ...view, actualTotalNis: ledger.summary.totalNis };
      });

      adminRoutes.get("/runs/:id/cost-events", async (request, reply) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        const run = await prisma.projectRun.findUnique({ where: { id } });
        if (!run) {
          reply.code(404);
          return { error: "not_found" };
        }
        return getRunCostLedger(id);
      });

      adminRoutes.get("/runs/:id/gemini-operations", async (request) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        const rows = await prisma.artifact.findMany({
          where: { runId: id, kind: "gemini_operation" },
          orderBy: { createdAt: "asc" }
        });
        return rows.map((row) => ({
          id: row.id,
          stage: row.stage,
          gcsPath: row.gcsPath,
          metadata: row.metadata,
          createdAt: row.createdAt.toISOString()
        }));
      });

      adminRoutes.get("/dashboard", async (request) => {
        await auditAdmin(request.user!.sub, "ADMIN_SENSITIVE_VIEW", "dashboard");
        return getAdminDashboard();
      });
      adminRoutes.get("/users", async (request) => {
        const query = z
          .object({
            page: z.coerce.number().int().positive().default(1),
            pageSize: z.coerce.number().int().min(1).max(100).default(25),
            search: z.string().trim().max(200).optional(),
            from: z.coerce.date().optional(),
            to: z.coerce.date().optional()
          })
          .parse(request.query);
        await auditAdmin(request.user!.sub, "ADMIN_SENSITIVE_VIEW", "users", undefined, {
          page: query.page,
          hasSearch: Boolean(query.search)
        });
        return getAdminUsers(query);
      });
      adminRoutes.get("/metrics", async (request) => {
        const now = new Date();
        const query = z
          .object({
            from: z.coerce.date().default(new Date(now.getTime() - 30 * 86_400_000)),
            to: z.coerce.date().default(now),
            bucket: z.enum(["day", "week"]).default("day")
          })
          .refine((value) => value.from <= value.to, "from must be before to")
          .refine(
            (value) => value.to.getTime() - value.from.getTime() <= 366 * 86_400_000,
            "date range is too large"
          )
          .parse(request.query);
        await auditAdmin(request.user!.sub, "ADMIN_SENSITIVE_VIEW", "metrics", undefined, {
          from: query.from.toISOString(),
          to: query.to.toISOString()
        });
        return getAdminOperationalMetrics(query.from, query.to, query.bucket);
      });

      adminRoutes.get("/providers", async (request) => {
        await auditAdmin(request.user!.sub, "ADMIN_SENSITIVE_VIEW", "provider_monitor");
        const inventory = await getProviderInventory();
        const rows = await prisma.providerMonitor.findMany({
          where: { provider: { in: inventory.map((entry) => entry.provider) } },
          include: { snapshots: { orderBy: { checkedAt: "desc" }, take: 1 } }
        });
        const byProvider = new Map(rows.map((row) => [row.provider, row]));
        return inventory.map((entry) => {
          const row = byProvider.get(entry.provider);
          const apiSelfCheck = entry.provider === "api";
          const now = new Date();
          return {
            id: row?.id ?? `inventory-${entry.provider}`,
            provider: entry.provider,
            displayName: entry.displayName,
            category: entry.category,
            company: entry.company,
            capability: entry.capability,
            configured: entry.configured,
            expectedFromRecentUsage: entry.expectedFromRecentUsage,
            metricType: row?.metricType ?? "SERVICE_HEALTH",
            unit: row?.unit ?? null,
            lastValue: row?.lastValue ?? null,
            lastCheckedAt: apiSelfCheck ? now : (row?.lastCheckedAt ?? null),
            warningThreshold: row?.warningThreshold ?? null,
            criticalThreshold: row?.criticalThreshold ?? null,
            estimatedRunwayHours: row?.estimatedRunwayHours ?? null,
            source: apiSelfCheck ? "api_request_self_check" : (row?.source ?? "inventory"),
            sourceRealtime: apiSelfCheck || (row?.sourceRealtime ?? false),
            lastErrorMessage: apiSelfCheck
              ? null
              : (row?.lastErrorMessage ??
                (!entry.configured && entry.expectedFromRecentUsage
                  ? "Recent usage exists but no active credential was found."
                  : null)),
            lastErrorCode: apiSelfCheck
              ? null
              : (row?.lastErrorCode ??
                (!entry.configured && entry.expectedFromRecentUsage ? "not_configured" : null)),
            billingUrl: row?.billingUrl ?? officialBillingUrl(entry.provider),
            enabled: row?.enabled ?? true,
            snapshots: apiSelfCheck
              ? [
                  {
                    healthy: true,
                    checkedAt: now,
                    details: { operationalStatus: "HEALTHY", runtime: "api" },
                    errorCode: null,
                    errorMessage: null
                  }
                ]
              : (row?.snapshots ?? [])
          };
        });
      });

      adminRoutes.post("/providers/refresh", async (request) => {
        await auditAdmin(request.user!.sub, "PROVIDER_MONITOR_REFRESH", "provider_monitor");
        await pollProviderMonitors(undefined, "api");
        clearServiceCapacityCache();
        return { ok: true };
      });

      adminRoutes.get("/services", async () => getAdminServicesOverview());

      adminRoutes.get("/service-status", async (request) => {
        const query = z.object({ live: z.enum(["1", "true"]).optional() }).parse(request.query ?? {});
        return getAdminServiceStatus({ live: query.live === "1" || query.live === "true" });
      });

      adminRoutes.patch("/providers/:id/thresholds", async (request, reply) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        const body = z
          .object({
            warningThreshold: z.number().nonnegative().nullable(),
            criticalThreshold: z.number().nonnegative().nullable(),
            enabled: z.boolean().optional()
          })
          .refine(
            (value) =>
              value.warningThreshold === null ||
              value.criticalThreshold === null ||
              value.criticalThreshold <= value.warningThreshold,
            "critical threshold must not exceed warning threshold"
          )
          .parse(request.body);
        const updated = await prisma.providerMonitor.update({ where: { id }, data: body }).catch(() => null);
        if (!updated) return reply.code(404).send({ error: "not_found" });
        await auditAdmin(request.user!.sub, "PROVIDER_THRESHOLD_UPDATE", "provider_monitor", id, body);
        return updated;
      });

      adminRoutes.get("/alerts", async (request) => {
        const inventory = await getProviderInventory();
        const query = z
          .object({
            page: z.coerce.number().int().positive().default(1),
            pageSize: z.coerce.number().int().min(1).max(100).default(25),
            status: z.enum(["OPEN", "ACKNOWLEDGED", "RESOLVED"]).optional(),
            search: z.string().trim().max(200).optional()
          })
          .parse(request.query);
        const where = {
          // A successful authenticated request to this route is the authoritative API
          // self-check. Legacy worker-to-localhost API alerts are therefore excluded.
          monitor: {
            provider: {
              in: inventory.map((entry) => entry.provider).filter((provider) => provider !== "api")
            }
          },
          ...(query.status ? { status: query.status } : {}),
          ...(query.search
            ? {
                OR: [
                  { title: { contains: query.search, mode: "insensitive" as const } },
                  { message: { contains: query.search, mode: "insensitive" as const } }
                ]
              }
            : {})
        };
        const [total, items] = await Promise.all([
          prisma.providerAlert.count({ where }),
          prisma.providerAlert.findMany({
            where,
            include: { monitor: { select: { provider: true, displayName: true, lastErrorCode: true } } },
            orderBy: { lastSeenAt: "desc" },
            skip: (query.page - 1) * query.pageSize,
            take: query.pageSize
          })
        ]);
        await auditAdmin(request.user!.sub, "ADMIN_SENSITIVE_VIEW", "provider_alert");
        return { items, total, page: query.page, pageSize: query.pageSize };
      });

      adminRoutes.post("/alerts/:id/acknowledge", async (request, reply) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        const updated = await prisma.providerAlert
          .update({
            where: { id },
            data: {
              status: "ACKNOWLEDGED",
              acknowledgedAt: new Date(),
              acknowledgedById: request.user!.sub
            }
          })
          .catch(() => null);
        if (!updated) return reply.code(404).send({ error: "not_found" });
        await auditAdmin(request.user!.sub, "PROVIDER_ALERT_ACKNOWLEDGE", "provider_alert", id);
        return updated;
      });

      adminRoutes.put("/devices/:deviceId/push-token", async (request) => {
        const { deviceId } = z.object({ deviceId: z.string().min(8).max(200) }).parse(request.params);
        const { token } = z.object({ token: z.string().min(20).max(4096) }).parse(request.body);
        await prisma.adminDevice.upsert({
          where: { userId_deviceId: { userId: request.user!.sub, deviceId } },
          create: { userId: request.user!.sub, deviceId, fcmToken: token },
          update: { fcmToken: token, revokedAt: null, lastSeenAt: new Date() }
        });
        return { ok: true };
      });

      adminRoutes.get("/devices", async (request) => {
        await auditAdmin(request.user!.sub, "ADMIN_SENSITIVE_VIEW", "admin_device");
        return prisma.adminDevice.findMany({
          where: { user: { role: "ADMIN" } },
          select: {
            id: true,
            userId: true,
            deviceId: true,
            platform: true,
            lastSeenAt: true,
            revokedAt: true,
            user: { select: { email: true } }
          },
          orderBy: { lastSeenAt: "desc" }
        });
      });

      adminRoutes.delete("/devices/:deviceId", async (request) => {
        const { deviceId } = z.object({ deviceId: z.string().min(8).max(200) }).parse(request.params);
        const now = new Date();
        await prisma.$transaction([
          prisma.adminDevice.updateMany({
            where: { deviceId },
            data: { revokedAt: now, fcmToken: null }
          }),
          prisma.mobileRefreshToken.updateMany({
            where: { deviceId, revokedAt: null },
            data: { revokedAt: now }
          })
        ]);
        await auditAdmin(request.user!.sub, "ADMIN_DEVICE_REVOKE", "admin_device", deviceId);
        return { ok: true };
      });

      adminRoutes.post("/providers/:provider/billing-link", async (request, reply) => {
        const { provider } = z.object({ provider: z.string().regex(/^[a-z0-9-]+$/) }).parse(request.params);
        const url = officialBillingUrl(provider);
        if (!url) return reply.code(404).send({ error: "billing_link_unavailable" });
        await auditAdmin(request.user!.sub, "PROVIDER_BILLING_OPEN", "provider_monitor", provider);
        return { url };
      });
      adminRoutes.get("/users/:id/pnl", async (request, reply) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        await auditAdmin(request.user!.sub, "ADMIN_SENSITIVE_VIEW", "user_pnl", id);
        const pnl = await getAdminUserPnl(id);
        if (!pnl) {
          reply.code(404);
          return { error: "not_found" };
        }
        return pnl;
      });

      adminRoutes.get("/customers", async (request) => {
        const query = z.object({ search: z.string().trim().max(200).optional() }).parse(request.query);
        await auditAdmin(request.user!.sub, "ADMIN_SENSITIVE_VIEW", "customers");
        return getAdminCustomers(query.search);
      });

      adminRoutes.get("/customers/:id", async (request, reply) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        await auditAdmin(request.user!.sub, "ADMIN_SENSITIVE_VIEW", "customer", id);
        const detail = await getAdminCustomerDetail(id);
        if (!detail) {
          reply.code(404);
          return { error: "not_found" };
        }
        return detail;
      });

      adminRoutes.post("/users/:id/credits", async (request) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        const body = z.object({ delta: z.number(), note: z.string().default("") }).parse(request.body);
        const balance = await adminAdjustCredits(id, body.delta, body.note);
        await auditAdmin(request.user!.sub, "ADMIN_CREDIT_ADJUST", "user", id, {
          delta: body.delta,
          note: body.note.slice(0, 200)
        });
        return { balance };
      });

      adminRoutes.patch("/users/:id", async (request, reply) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        const body = AdminUserUpdateSchema.parse(request.body);
        if (id === request.user!.sub && body.role === "USER") {
          return reply.code(400).send({ error: "cannot_demote_self" });
        }
        try {
          const passwordHash = body.password ? await hashPassword(body.password) : undefined;
          const updated = await updateAdminUser(id, body, { passwordHash });
          await auditAdmin(request.user!.sub, "ADMIN_USER_UPDATE", "user", id, {
            fields: Object.keys(body)
          });
          return updated;
        } catch (err) {
          if (err instanceof AdminUserEmailTakenError) return reply.code(409).send({ error: "email_taken" });
          reply.code(404);
          return { error: "not_found" };
        }
      });

      adminRoutes.post("/users", async (request, reply) => {
        const body = AdminUserCreateSchema.parse(request.body);
        try {
          const id = await adminCreateUser({
            email: body.email,
            name: body.name,
            role: body.role,
            freeVideosLimit: body.freeVideosLimit,
            passwordHash: body.password ? await hashPassword(body.password) : null
          });
          if (body.credits > 0) await adminAdjustCredits(id, body.credits, "initial credits (admin created)");
          await auditAdmin(request.user!.sub, "ADMIN_USER_CREATE", "user", id, {
            role: body.role,
            credits: body.credits,
            withPassword: Boolean(body.password)
          });
          return reply.code(201).send({ id });
        } catch (err) {
          if (err instanceof UserEmailTakenError) return reply.code(409).send({ error: "email_taken" });
          throw err;
        }
      });

      adminRoutes.delete("/users/:id", async (request, reply) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        if (id === request.user!.sub) return reply.code(400).send({ error: "cannot_delete_self" });
        const deleted = await deleteAdminUser(id);
        if (!deleted) return reply.code(404).send({ error: "not_found" });
        await auditAdmin(request.user!.sub, "ADMIN_USER_DELETE", "user", id);
        return { ok: true };
      });

      adminRoutes.get("/settings", async (request) => {
        await auditAdmin(request.user!.sub, "ADMIN_SENSITIVE_VIEW", "platform_settings");
        return getPlatformSettings();
      });

      adminRoutes.patch("/settings", async (request) => {
        const body = PlatformSettingsPatchSchema.parse(request.body);
        const updated = await updatePlatformSettings(body);
        await auditAdmin(request.user!.sub, "ADMIN_SETTINGS_UPDATE", "platform_settings", "platform", {
          fields: Object.keys(body)
        });
        return updated;
      });

      adminRoutes.get("/creative-catalog", async () => getAdminCreativeCatalog());
      adminRoutes.post("/creative-catalog/fields", async (request) => {
        await createCreativeField(CreativeFieldCreateSchema.parse(request.body));
        return getAdminCreativeCatalog();
      });
      adminRoutes.patch("/creative-catalog/fields/:id", async (request) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        await updateCreativeField(id, CreativeFieldUpdateSchema.parse(request.body));
        return getAdminCreativeCatalog();
      });
      adminRoutes.patch("/creative-catalog/fields/:id/active", async (request) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        const { active } = CreativeActivePatchSchema.parse(request.body);
        await setCreativeFieldActive(id, active);
        return getAdminCreativeCatalog();
      });
      adminRoutes.delete("/creative-catalog/fields/:id", async (request) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        await deleteCreativeField(id);
        return getAdminCreativeCatalog();
      });
      adminRoutes.post("/creative-catalog/fields/reorder", async (request) => {
        await reorderCreativeFields(CreativeReorderSchema.parse(request.body).ids);
        return getAdminCreativeCatalog();
      });
      adminRoutes.post("/creative-catalog/fields/:fieldId/options", async (request) => {
        const { fieldId } = z.object({ fieldId: z.string() }).parse(request.params);
        await createCreativeOption(fieldId, CreativeOptionCreateSchema.parse(request.body));
        return getAdminCreativeCatalog();
      });
      adminRoutes.patch("/creative-catalog/options/:id", async (request) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        await updateCreativeOption(id, CreativeOptionUpdateSchema.parse(request.body));
        return getAdminCreativeCatalog();
      });
      adminRoutes.patch("/creative-catalog/options/:id/active", async (request) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        const { active } = CreativeActivePatchSchema.parse(request.body);
        await setCreativeOptionActive(id, active);
        return getAdminCreativeCatalog();
      });
      adminRoutes.delete("/creative-catalog/options/:id", async (request) => {
        const { id } = z.object({ id: z.string() }).parse(request.params);
        await deleteCreativeOption(id);
        return getAdminCreativeCatalog();
      });
      adminRoutes.post("/creative-catalog/fields/:fieldId/options/reorder", async (request) => {
        const { fieldId } = z.object({ fieldId: z.string() }).parse(request.params);
        await reorderCreativeOptions(fieldId, CreativeReorderSchema.parse(request.body).ids);
        return getAdminCreativeCatalog();
      });
    },
    { prefix: "/admin" }
  );
}
