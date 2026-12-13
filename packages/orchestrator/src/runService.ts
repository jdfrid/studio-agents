import { prisma, Prisma } from "@studio/infra-prisma";
import {
  BriefInputSchema,
  CREDIT_NEW_VIDEO,
  STAGE_ORDER,
  ScriptOutputSchema,
  VisualCorrectionsRequestSchema,
  applyVisualCorrections,
  stageRequiresApproval,
  type ApprovalMode,
  nextStage,
  type BriefInput,
  type ProjectRunView,
  type StageName,
  type StageStatus,
  type ArtifactKind
} from "@studio/shared";
import { enqueueStage } from "./queue.js";
import { fromPrismaStage, toPrismaStage } from "./stageMap.js";
import { createArtifactsRepo } from "./repos.js";
import { downstreamStages, parseStageOutput } from "./stageOutput.js";

export async function createRun(input: {
  tenantSlug?: string;
  brief: BriefInput;
  userId?: string;
  skipCreditCheck?: boolean;
  creditCost?: number;
  /** Spend one goodwill free video. If none remain, charge paidCost instead. */
  useGoodwill?: boolean;
  paidCost?: number;
  parentRunId?: string;
  automationJobId?: string;
  /** Creem moderation result that authorizes the generation-wallet debit. */
  moderationId?: string | null;
}): Promise<ProjectRunView> {
  let tenantId: string;
  if (input.userId) {
    const user = await prisma.user.findUnique({ where: { id: input.userId } });
    if (!user) throw new Error("User not found");
    tenantId = user.tenantId;
  } else {
    const slug = input.tenantSlug ?? "demo";
    const tenant = await prisma.tenant.upsert({
      where: { slug },
      update: {},
      create: { slug, name: slug }
    });
    tenantId = tenant.id;
  }

  const brief = BriefInputSchema.parse(input.brief);
  const approvalMode = (brief.approvalMode ?? "auto") as ApprovalMode;

  const run = await prisma.projectRun.create({
    data: {
      tenantId,
      userId: input.userId ?? null,
      status: "RUNNING",
      currentStage: "brief",
      brief: brief as object,
      approvalMode,
      parentRunId: input.parentRunId ?? null,
      automationJobId: input.automationJobId ?? null,
      stages: {
        create: STAGE_ORDER.map((stage) => ({
          stage: toPrismaStage(stage),
          status: stage === "brief" ? "QUEUED" : "PENDING"
        }))
      }
    },
    include: { stages: true }
  });

  if (input.userId && !input.skipCreditCheck) {
    const { reserveCredits } = await import("@studio/billing");
    let cost = input.creditCost ?? CREDIT_NEW_VIDEO;
    if (input.useGoodwill && cost <= 0) {
      const taken = await prisma.user.updateMany({
        where: { id: input.userId, goodwillFreeVideos: { gt: 0 } },
        data: { goodwillFreeVideos: { decrement: 1 } }
      });
      if (taken.count === 0) cost = input.paidCost ?? CREDIT_NEW_VIDEO;
    }
    try {
      await reserveCredits(input.userId, run.id, cost, { moderationId: input.moderationId });
    } catch (error) {
      await prisma.projectRun.delete({ where: { id: run.id } }).catch(() => undefined);
      throw error;
    }
  }

  await audit(tenantId, "run_created", "ProjectRun", run.id, { brief, userId: input.userId });
  const briefStage = run.stages.find((s) => fromPrismaStage(s.stage) === "brief");
  try {
    await enqueueStage("brief", { runId: run.id, stage: "brief" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (briefStage) await recordStageError(briefStage.id, `enqueue_failed: ${message}`);
    await setRunStatus(run.id, "FAILED", "brief");
    if (input.userId) {
      const { releaseCredits } = await import("@studio/billing");
      await releaseCredits(run.id).catch(() => undefined);
    }
    throw error;
  }
  return getRun(run.id) as Promise<ProjectRunView>;
}

export async function getRun(runId: string, userId?: string): Promise<ProjectRunView | null> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, include: { stages: true } });
  if (!run) return null;
  if (userId && run.userId && run.userId !== userId) return null;
  return toView(run);
}

export async function reusableGcsPathsForRun(runId: string, userId: string): Promise<Set<string> | null> {
  const run = await prisma.projectRun.findFirst({
    where: { id: runId, userId },
    include: {
      artifacts: { select: { gcsPath: true } },
      stages: { where: { stage: "brief" }, take: 1 }
    }
  });
  if (!run) return null;
  const paths = new Set<string>();
  for (const artifact of run.artifacts) {
    if (artifact.gcsPath) paths.add(artifact.gcsPath);
  }
  const brief = run.brief as { attachments?: Array<{ gcsPath?: string }> };
  for (const attachment of brief.attachments ?? []) {
    if (attachment.gcsPath) paths.add(attachment.gcsPath);
  }
  const output = run.stages[0]?.output as {
    visualAnchors?: Array<{ gcsPath?: string }>;
    voiceCloneSample?: { gcsPath?: string } | null;
    videoInsert?: { gcsPath?: string } | null;
    branding?: { logo?: { gcsPath?: string } | null } | null;
  } | null;
  for (const anchor of output?.visualAnchors ?? []) {
    if (anchor.gcsPath) paths.add(anchor.gcsPath);
  }
  if (output?.voiceCloneSample?.gcsPath) paths.add(output.voiceCloneSample.gcsPath);
  if (output?.videoInsert?.gcsPath) paths.add(output.videoInsert.gcsPath);
  if (output?.branding?.logo?.gcsPath) paths.add(output.branding.logo.gcsPath);
  return paths;
}

export async function approveStage(runId: string, stage: StageName): Promise<ProjectRunView | null> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, include: { stages: true } });
  if (!run) return null;
  const stageRow = run.stages.find((s) => fromPrismaStage(s.stage) === stage);
  if (!stageRow || stageRow.status !== "AWAITING_APPROVAL") return toView(run);
  const next = nextStage(stage);
  if (!next) {
    await prisma.$transaction([
      prisma.stageExecution.update({ where: { id: stageRow.id }, data: { status: "COMPLETED" } }),
      prisma.projectRun.update({ where: { id: run.id }, data: { status: "COMPLETED", currentStage: null } })
    ]);
    await audit(run.tenantId, "stage_approved_terminal", "StageExecution", stageRow.id, { stage });
  } else {
    const nextStageRow = run.stages.find((s) => fromPrismaStage(s.stage) === next);
    await prisma.$transaction([
      prisma.stageExecution.update({ where: { id: stageRow.id }, data: { status: "COMPLETED" } }),
      ...(nextStageRow
        ? [
            prisma.stageExecution.update({
              where: { id: nextStageRow.id },
              data: { status: "QUEUED" }
            })
          ]
        : []),
      prisma.projectRun.update({ where: { id: run.id }, data: { currentStage: toPrismaStage(next), status: "RUNNING" } })
    ]);
    await audit(run.tenantId, "stage_approved", "StageExecution", stageRow.id, { stage, next });
    try {
      await enqueueStage(next, { runId: run.id, stage: next });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (nextStageRow) await recordStageError(nextStageRow.id, `enqueue_failed: ${message}`);
      await setRunStatus(run.id, "FAILED", next);
      throw error;
    }
  }
  return getRun(runId);
}

export async function updateStageOutput(
  runId: string,
  stage: StageName,
  output: unknown,
  options?: { continuePipeline?: boolean }
): Promise<ProjectRunView | null> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, include: { stages: true } });
  if (!run) return null;
  const stageRow = run.stages.find((s) => fromPrismaStage(s.stage) === stage);
  if (!stageRow) return toView(run);

  const validated = parseStageOutput(stage, output);
  const approvalMode = ((run.brief as { approvalMode?: ApprovalMode })?.approvalMode ??
    run.approvalMode ??
    "manual") as ApprovalMode;
  const status = shouldWaitForApproval(stage, approvalMode) ? "AWAITING_APPROVAL" : "COMPLETED";
  const continuePipeline = options?.continuePipeline !== false;

  await invalidateDownstreamStages(runId, stage);
  await recordStageOutput(stageRow.id, validated, status);
  await audit(run.tenantId, "stage_output_updated", "StageExecution", stageRow.id, { stage, manual: true });

  if (status === "AWAITING_APPROVAL") {
    await setRunStatus(runId, "AWAITING_APPROVAL", stage);
    return getRun(runId);
  }

  if (continuePipeline) {
    await advanceFromCompletedStage(runId, stage);
  }

  return getRun(runId);
}

async function cloneRunForCorrection(sourceId: string): Promise<string> {
  const source = await prisma.projectRun.findUnique({
    where: { id: sourceId },
    include: { stages: true, artifacts: true }
  });
  if (!source) throw new Error("run_not_found");

  const child = await prisma.projectRun.create({
    data: {
      tenantId: source.tenantId,
      userId: source.userId,
      status: source.status,
      currentStage: source.currentStage,
      brief: source.brief as Prisma.InputJsonValue,
      approvalMode: source.approvalMode,
      isCorrectionRun: true,
      parentRunId: source.id,
      stages: {
        create: source.stages.map((stage) => ({
          stage: stage.stage,
          status: stage.status,
          attempts: 0,
          input: (stage.input ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          output: (stage.output ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          startedAt: stage.startedAt,
          completedAt: stage.completedAt
        }))
      }
    }
  });

  if (source.artifacts.length) {
    await prisma.artifact.createMany({
      data: source.artifacts.map((artifact) => ({
        runId: child.id,
        stage: artifact.stage,
        kind: artifact.kind,
        gcsPath: artifact.gcsPath,
        mimeType: artifact.mimeType,
        sizeBytes: artifact.sizeBytes,
        metadata: artifact.metadata as Prisma.InputJsonValue
      }))
    });
  }

  await audit(source.tenantId, "run_correction_forked", "ProjectRun", child.id, {
    parentRunId: source.id
  });
  return child.id;
}

/**
 * Persist visual correction notes on the script, then optionally re-run asset/render
 * without wiping audio (previous bug: invalidating from script cleared voice clips).
 * Significant corrections on a completed video fork a child run so the original file stays available.
 */
export async function applyVisualCorrectionsToRun(
  runId: string,
  body: unknown,
  userId?: string,
  options?: { alreadyForked?: boolean }
): Promise<ProjectRunView | null> {
  const input = VisualCorrectionsRequestSchema.parse(body);
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, include: { stages: true } });
  if (!run) return null;
  if (userId && run.userId && run.userId !== userId) return null;
  if (run.status === "COMPLETED" && input.rerunFrom && !options?.alreadyForked) {
    const childId = await cloneRunForCorrection(runId);
    return applyVisualCorrectionsToRun(childId, input, userId, { alreadyForked: true });
  }
  const scriptRow = run.stages.find((s) => fromPrismaStage(s.stage) === "script");
  if (!scriptRow?.output) throw new Error("שלב התסריט עדיין לא הושלם — לא ניתן להחיל תיקונים");

  const script = ScriptOutputSchema.parse(scriptRow.output);
  const patched = applyVisualCorrections(script, input);
  await recordStageOutput(scriptRow.id, patched, "COMPLETED");
  await audit(run.tenantId, "visual_corrections_applied", "StageExecution", scriptRow.id, {
    rerunFrom: input.rerunFrom ?? null
  });

  if (input.rerunFrom === "asset") {
    // Keep audio; clear asset → package → render → series, then regenerate visuals.
    await invalidateDownstreamStages(runId, "audio");
    return rerunStage(runId, "asset");
  }
  if (input.rerunFrom === "render") {
    // Keep package timeline + audio/assets; only re-render video.
    await invalidateDownstreamStages(runId, "package");
    return rerunStage(runId, "render");
  }
  return getRun(runId);
}

/** After a stage is manually marked COMPLETED (auto approval), enqueue the next stage. */
async function advanceFromCompletedStage(runId: string, stage: StageName): Promise<void> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, include: { stages: true } });
  if (!run) return;
  const next = nextStage(stage);
  if (!next) {
    await setRunStatus(runId, "COMPLETED", null);
    return;
  }
  const nextStageRow = run.stages.find((s) => fromPrismaStage(s.stage) === next);
  await prisma.$transaction([
    ...(nextStageRow
      ? [
          prisma.stageExecution.update({
            where: { id: nextStageRow.id },
            data: {
              status: "QUEUED",
              error: null,
              output: Prisma.DbNull,
              attempts: 0,
              completedAt: null,
              startedAt: null
            }
          })
        ]
      : []),
    prisma.projectRun.update({
      where: { id: run.id },
      data: { currentStage: toPrismaStage(next), status: "RUNNING" }
    })
  ]);
  try {
    await enqueueStage(next, { runId: run.id, stage: next });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (nextStageRow) await recordStageError(nextStageRow.id, `enqueue_failed: ${message}`);
    await setRunStatus(run.id, "FAILED", next);
    throw error;
  }
}

export interface StageArtifactAttachVoice {
  type: "voice";
  sceneId: string;
}
export interface StageArtifactAttachMusic {
  type: "music";
}
export interface StageArtifactAttachFrame {
  type: "referenceFrame" | "firstFrame" | "lastFrame" | "background";
  sceneId: string;
}
export interface StageArtifactAttachSceneClip {
  type: "sceneClip";
  sceneId: string;
}
export interface StageArtifactAttachFinal {
  type: "final";
}

export interface StageArtifactAttachVisualAnchor {
  type: "visualAnchor";
  sceneId?: string;
}

export type StageArtifactAttach =
  | StageArtifactAttachVoice
  | StageArtifactAttachMusic
  | StageArtifactAttachFrame
  | StageArtifactAttachSceneClip
  | StageArtifactAttachFinal
  | StageArtifactAttachVisualAnchor;

export async function uploadStageArtifact(
  runId: string,
  stage: StageName,
  input: {
    kind: string;
    filename: string;
    mimeType: string;
    body: Buffer;
    attach: StageArtifactAttach;
  }
): Promise<ProjectRunView | null> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, include: { stages: true } });
  if (!run) return null;
  const stageRow = run.stages.find((s) => fromPrismaStage(s.stage) === stage);
  if (!stageRow?.output) throw new Error(`Stage ${stage} has no output to attach artifact to`);

  const artifacts = createArtifactsRepo();
  const kind = resolveArtifactKind(input.attach, input.mimeType);
  const saved = await artifacts.save({
    runId,
    stage,
    kind,
    body: input.body,
    mimeType: input.mimeType,
    filename: input.filename,
    metadata: { manualUpload: true, attach: input.attach }
  });

  let signedUrl: string | null = null;
  try {
    signedUrl = await artifacts.signedUrl(saved.id);
  } catch {
    signedUrl = null;
  }
  const output = applyArtifactAttach(stageRow.output, input.attach, saved, signedUrl);
  return updateStageOutput(runId, stage, output);
}

function resolveArtifactKind(attach: StageArtifactAttach, mimeType: string): ArtifactKind {
  switch (attach.type) {
    case "visualAnchor":
      return mimeType.startsWith("video/") ? "scene_video_source" : "scene_image_source";
    case "voice":
      return "voice_clip";
    case "music":
      return "music_track";
    case "sceneClip":
      return "scene_rendered_clip";
    case "final":
      return "final_video";
    case "referenceFrame":
      return "scene_reference_frame";
    case "firstFrame":
      return "scene_first_frame";
    case "lastFrame":
      return "scene_last_frame";
    case "background":
      return mimeType.startsWith("video/") ? "scene_video_source" : "scene_image_source";
    default:
      return mimeType.startsWith("video/") ? "scene_video_source" : "scene_image_source";
  }
}

function applyArtifactAttach(
  rawOutput: unknown,
  attach: StageArtifactAttach,
  artifact: { id: string; gcsPath: string; mimeType: string },
  signedUrl: string | null = null
): unknown {
  const output = structuredClone(rawOutput) as Record<string, unknown>;

  if (attach.type === "visualAnchor") {
    if (attach.sceneId && Array.isArray(output.perScene)) {
      const perScene = output.perScene as Array<Record<string, unknown>>;
      let row = perScene.find((s) => s.sceneId === attach.sceneId);
      if (!row) {
        row = { sceneId: attach.sceneId, kind: "image", sourceProvider: "manual" };
        perScene.push(row);
      }
      row.referenceFrame = {
        artifactId: artifact.id,
        gcsPath: artifact.gcsPath,
        signedUrl,
        prompt: "manual upload",
        model: "manual"
      };
      row.artifactId = artifact.id;
      row.gcsPath = artifact.gcsPath;
      row.mimeType = artifact.mimeType;
      output.perScene = perScene;
      return output;
    }
    if (typeof output.summary === "string") {
      const anchors = Array.isArray(output.visualAnchors)
        ? (output.visualAnchors as Array<Record<string, unknown>>)
        : [];
      anchors.push({
        name: artifact.gcsPath.split("/").pop() ?? "visual-anchor",
        gcsPath: artifact.gcsPath,
        mimeType: artifact.mimeType,
        role: "anchor"
      });
      output.visualAnchors = anchors;
      return output;
    }
    output.visualAnchorGcsPath = artifact.gcsPath;
    return output;
  }

  if (attach.type === "music") {
    const music = (output.music ?? {}) as Record<string, unknown>;
    music.artifactId = artifact.id;
    music.gcsPath = artifact.gcsPath;
    music.requiresExternalMusic = false;
    music.unavailableReason = null;
    output.music = music;
    return output;
  }

  if (attach.type === "voice") {
    const perScene = Array.isArray(output.perScene) ? (output.perScene as Array<Record<string, unknown>>) : [];
    const row = perScene.find((s) => s.sceneId === attach.sceneId);
    if (!row) throw new Error(`Scene ${attach.sceneId} not found in audio output`);
    row.voiceArtifactId = artifact.id;
    row.voiceGcsPath = artifact.gcsPath;
    row.voiceError = null;
    output.perScene = perScene;
    return output;
  }

  if (attach.type === "sceneClip") {
    const perScene = Array.isArray(output.perScene) ? (output.perScene as Array<Record<string, unknown>>) : [];
    let row = perScene.find((s) => s.sceneId === attach.sceneId);
    if (!row) {
      row = { sceneId: attach.sceneId, durationSeconds: 0, provider: "manual" };
      perScene.push(row);
    }
    row.artifactId = artifact.id;
    row.gcsPath = artifact.gcsPath;
    output.perScene = perScene;
    return output;
  }

  if (attach.type === "final") {
    output.finalArtifactId = artifact.id;
    output.finalGcsPath = artifact.gcsPath;
    output.finalSignedUrl = null;
    return output;
  }

  const perScene = Array.isArray(output.perScene) ? (output.perScene as Array<Record<string, unknown>>) : [];
  let row = perScene.find((s) => s.sceneId === attach.sceneId);
  if (!row) {
    row = {
      sceneId: attach.sceneId,
      kind: "image",
      sourceProvider: "manual",
      sourceUrl: null,
      artifactId: artifact.id,
      gcsPath: artifact.gcsPath,
      mimeType: artifact.mimeType,
      width: null,
      height: null
    };
    perScene.push(row);
    output.perScene = perScene;
  }

  row.artifactId = artifact.id;
  row.gcsPath = artifact.gcsPath;
  row.mimeType = artifact.mimeType;
  row.kind = artifact.mimeType.startsWith("video/") ? "video" : "image";

  if (attach.type === "background") {
    return output;
  }

  const frame = {
    artifactId: artifact.id,
    gcsPath: artifact.gcsPath,
    signedUrl,
    prompt: "manual upload",
    model: "manual"
  };
  row[attach.type] = frame;
  return output;
}

async function invalidateDownstreamStages(runId: string, fromStage: StageName): Promise<void> {
  for (const stage of downstreamStages(fromStage)) {
    await prisma.stageExecution.updateMany({
      where: { runId, stage: toPrismaStage(stage), status: { not: "PENDING" } },
      data: { status: "PENDING", output: Prisma.DbNull, error: null, attempts: 0, completedAt: null, startedAt: null }
    });
  }
}

export async function rerunStage(runId: string, stage: StageName): Promise<ProjectRunView | null> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, include: { stages: true } });
  if (!run) return null;
  const stageRow = run.stages.find((s) => fromPrismaStage(s.stage) === stage);
  if (!stageRow) return toView(run);
  await prisma.$transaction([
    prisma.stageExecution.update({
      where: { id: stageRow.id },
      data: { status: "QUEUED", error: null, output: Prisma.DbNull, attempts: 0 }
    }),
    prisma.projectRun.update({ where: { id: run.id }, data: { currentStage: toPrismaStage(stage), status: "RUNNING" } })
  ]);
  await audit(run.tenantId, "stage_rerun", "StageExecution", stageRow.id, { stage });
  try {
    await enqueueStage(stage, { runId: run.id, stage });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await recordStageError(stageRow.id, `enqueue_failed: ${message}`);
    await setRunStatus(run.id, "FAILED", stage);
    throw error;
  }
  return getRun(runId);
}

/** Keep script output; clear audio+downstream and re-queue audio (used after narration rewrite). */
export async function invalidateDownstreamAndRerunAudio(runId: string): Promise<ProjectRunView | null> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, include: { stages: true } });
  if (!run) return null;
  const audioRow = run.stages.find((s) => fromPrismaStage(s.stage) === "audio");
  if (!audioRow) return toView(run);
  await prisma.$transaction([
    prisma.stageExecution.update({
      where: { id: audioRow.id },
      data: {
        status: "QUEUED",
        error: null,
        output: Prisma.DbNull,
        attempts: 0,
        completedAt: null,
        startedAt: null
      }
    }),
    prisma.projectRun.update({
      where: { id: run.id },
      data: { currentStage: toPrismaStage("audio"), status: "RUNNING" }
    })
  ]);
  await invalidateDownstreamStages(runId, "audio");
  await audit(run.tenantId, "align_dubbing_rerun_audio", "StageExecution", audioRow.id, {});
  try {
    await enqueueStage("audio", { runId: run.id, stage: "audio" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await recordStageError(audioRow.id, `enqueue_failed: ${message}`);
    await setRunStatus(run.id, "FAILED", "audio");
    throw error;
  }
  return getRun(runId);
}

export function shouldWaitForApproval(stage: StageName, approvalMode: ApprovalMode = "manual"): boolean {
  return stageRequiresApproval(stage, approvalMode);
}

export async function maybeAutoApprove(runId: string, stage: StageName): Promise<boolean> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, include: { stages: true } });
  if (!run) return false;
  const approvalMode = (run.approvalMode ?? "manual") as ApprovalMode;
  if (shouldWaitForApproval(stage, approvalMode)) return false;
  const stageRow = run.stages.find((s) => fromPrismaStage(s.stage) === stage);
  if (!stageRow || stageRow.status !== "AWAITING_APPROVAL") return false;
  await approveStage(runId, stage);
  return true;
}

export async function recordStageStart(stageExecutionId: string): Promise<void> {
  await prisma.stageExecution.update({
    where: { id: stageExecutionId },
    data: { status: "RUNNING", startedAt: new Date(), attempts: { increment: 1 } }
  });
}

export async function recordStageOutput(
  stageExecutionId: string,
  output: unknown,
  status: StageStatus
): Promise<void> {
  await prisma.stageExecution.update({
    where: { id: stageExecutionId },
    data: {
      output: output as object,
      status,
      completedAt: status === "COMPLETED" || status === "AWAITING_APPROVAL" ? new Date() : null,
      error: null
    }
  });
}

export async function recordStageError(stageExecutionId: string, error: string): Promise<void> {
  await prisma.stageExecution.update({
    where: { id: stageExecutionId },
    data: { status: "FAILED", error, completedAt: new Date() }
  });
}

export async function setRunStatus(
  runId: string,
  status: "RUNNING" | "AWAITING_APPROVAL" | "FAILED" | "COMPLETED" | "CANCELLED",
  currentStage: StageName | null
): Promise<void> {
  await prisma.projectRun.update({
    where: { id: runId },
    data: { status, currentStage: currentStage ? toPrismaStage(currentStage) : null }
  });
  if (status === "COMPLETED") {
    const { commitCredits } = await import("@studio/billing");
    await commitCredits(runId).catch(() => undefined);
    await syncAutomationJobFromRun(runId, "ready").catch(() => undefined);
    const { maybeAutoDistribute } = await import("./distribution/auto.js");
    await maybeAutoDistribute(runId).catch(() => undefined);
  }
  if (status === "FAILED" || status === "CANCELLED") {
    const { releaseCredits } = await import("@studio/billing");
    await releaseCredits(runId).catch(() => undefined);
    await syncAutomationJobFromRun(runId, "failed").catch(() => undefined);
  }
  if (status === "FAILED") {
    const { compensateFailedProduction } = await import("./failureCompensation.js");
    await compensateFailedProduction(runId).catch((error) => {
      console.error("[failure-compensation]", error instanceof Error ? error.message : error);
    });
  }
}

async function syncAutomationJobFromRun(runId: string, status: "ready" | "failed"): Promise<void> {
  const run = await prisma.projectRun.findUnique({
    where: { id: runId },
    select: { automationJobId: true }
  });
  if (!run?.automationJobId) return;
  await prisma.automationJob.update({
    where: { id: run.automationJobId },
    data: {
      status,
      runId,
      ...(status === "failed" ? { error: "run_failed" } : { error: null })
    }
  });
}

/** Stop queue work and remove the run so it cannot keep retrying. */
export async function deleteRun(runId: string, userId?: string): Promise<boolean> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId }, include: { stages: true } });
  if (!run) return false;
  if (userId && run.userId && run.userId !== userId) return false;

  const { removeRunQueueJobs } = await import("./queue.js");
  await removeRunQueueJobs(runId);

  await prisma.stageExecution.updateMany({
    where: {
      runId,
      status: { in: ["PENDING", "QUEUED", "RUNNING", "AWAITING_APPROVAL", "FAILED"] }
    },
    data: { status: "CANCELLED", completedAt: new Date(), error: null }
  });
  await prisma.projectRun.update({
    where: { id: runId },
    data: { status: "CANCELLED", currentStage: null }
  });
  await releaseCreditsSafe(runId);
  await audit(run.tenantId, "run_deleted", "ProjectRun", runId, { previousStatus: run.status });

  await prisma.projectRun.delete({ where: { id: runId } });
  return true;
}

async function releaseCreditsSafe(runId: string): Promise<void> {
  const { releaseCredits } = await import("@studio/billing");
  await releaseCredits(runId).catch(() => undefined);
}

export async function audit(tenantId: string, action: string, entity: string, entityId: string | null, metadata: Record<string, unknown>) {
  await prisma.auditLog.create({
    data: { tenantId, action, entity, entityId: entityId ?? null, metadata: metadata as object }
  });
}

function toView(run: {
  id: string;
  tenantId: string;
  userId?: string | null;
  status: string;
  currentStage: string | null;
  brief: unknown;
  approvalMode?: string;
  createdAt: Date;
  updatedAt: Date;
  stages: Array<{
    id: string;
    stage: string;
    status: string;
    attempts: number;
    startedAt: Date | null;
    completedAt: Date | null;
    error: string | null;
    input: unknown;
    output: unknown;
  }>;
}): ProjectRunView {
  return {
    id: run.id,
    tenantId: run.tenantId,
    userId: run.userId ?? null,
    status: run.status as ProjectRunView["status"],
    currentStage: run.currentStage ? (fromPrismaStage(run.currentStage as any) as StageName) : null,
    brief: BriefInputSchema.parse(run.brief),
    approvalMode: (run.approvalMode as ApprovalMode) ?? undefined,
    parentRunId: "parentRunId" in run ? ((run as { parentRunId?: string | null }).parentRunId ?? null) : null,
    isCorrectionRun: "isCorrectionRun" in run ? Boolean((run as { isCorrectionRun?: boolean }).isCorrectionRun) : false,
    failureFreeVideoGranted:
      "failureFreeVideoGranted" in run
        ? Boolean((run as { failureFreeVideoGranted?: boolean }).failureFreeVideoGranted)
        : false,
    automationJobId:
      "automationJobId" in run ? ((run as { automationJobId?: string | null }).automationJobId ?? null) : null,
    createdAt: run.createdAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(),
    stages: run.stages.map((s) => ({
      id: s.id,
      stage: fromPrismaStage(s.stage as any) as StageName,
      status: s.status as StageStatus,
      attempts: s.attempts,
      startedAt: s.startedAt?.toISOString() ?? null,
      completedAt: s.completedAt?.toISOString() ?? null,
      error: s.error ?? null,
      input: s.input ?? null,
      output: s.output ?? null
    }))
  };
}
