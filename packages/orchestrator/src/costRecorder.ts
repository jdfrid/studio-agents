import { prisma } from "@studio/infra-prisma";
import {
  computeCostAmounts,
  normalizeUsageMetadata,
  summarizeRunCosts,
  type CostEventSummary,
  type CostEventView,
  type CostRecorder,
  type CostUsageRecord,
  type StageName
} from "@studio/shared";
import { fromPrismaStage, toPrismaStage } from "./stageMap.js";

export interface CostRecorderContext {
  tenantId: string;
  runId: string;
  stage: StageName;
  stageExecutionId: string;
  attempt: number;
}

export function createCostRecorder(ctx: CostRecorderContext): CostRecorder {
  return {
    async record(event: CostUsageRecord): Promise<void> {
      const usageMetadata =
        event.usageMetadata ??
        (event.metadata?.usageMetadata && typeof event.metadata.usageMetadata === "object"
          ? normalizeUsageMetadata(event.metadata.usageMetadata as Record<string, unknown>)
          : null);

      const pricingSource =
        event.pricingSource ??
        (typeof event.metadata?.pricingSource === "string"
          ? (event.metadata.pricingSource as CostUsageRecord["pricingSource"])
          : undefined);

      const { costUsd, costNis, charged } = computeCostAmounts(event.activityType, event.billedUnits, {
        model: event.model ?? undefined,
        generateAudio: event.generateAudio,
        charged: event.charged,
        usageMetadata,
        pricingSource
      });

      const metadata = {
        ...(event.metadata ?? {}),
        ...(pricingSource ? { pricingSource } : {}),
        ...(event.inputTokens != null ? { inputTokens: event.inputTokens } : {}),
        ...(event.outputTokens != null ? { outputTokens: event.outputTokens } : {}),
        ...(usageMetadata?.raw ? { usageMetadata: usageMetadata.raw } : {})
      };

      const row = {
        tenantId: ctx.tenantId,
        runId: ctx.runId,
        stageExecutionId: ctx.stageExecutionId,
        attempt: ctx.attempt,
        stage: toPrismaStage(ctx.stage),
        activityType: event.activityType as never,
        sceneId: event.sceneId ?? null,
        model: event.model ?? null,
        startedAt: event.startedAt ?? new Date(),
        durationMs: event.durationMs ?? null,
        billedUnits: event.billedUnits,
        unit: event.unit as never,
        costUsd,
        costNis,
        charged: charged as never,
        metadata: metadata as object
      };
      try {
        await prisma.costEvent.create({ data: row });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (event.unit === "tokens" && /CostBilledUnit|invalid input value for enum/i.test(message)) {
          try {
            await prisma.costEvent.create({
              data: { ...row, unit: fallbackUnit(event.activityType) as never }
            });
            return;
          } catch (retryError) {
            console.error("[cost-recorder] failed to persist CostEvent", {
              runId: ctx.runId,
              stage: ctx.stage,
              activityType: event.activityType,
              error: retryError instanceof Error ? retryError.message : String(retryError)
            });
            return;
          }
        }
        // Never fail a pipeline stage because cost logging failed.
        console.error("[cost-recorder] failed to persist CostEvent", {
          runId: ctx.runId,
          stage: ctx.stage,
          activityType: event.activityType,
          error: message
        });
      }
    }
  };
}

export function noopCostRecorder(): CostRecorder {
  return { async record() {} };
}

function fallbackUnit(activityType: string): string {
  switch (activityType) {
    case "gemini_image":
      return "image_call";
    case "gemini_tts":
      return "tts_call";
    case "gemini_music":
      return "music_seconds";
    case "veo_video":
      return "veo_seconds";
    case "gcs_upload":
    case "gcs_storage":
      return "bytes";
    default:
      return "text_call";
  }
}

function rowToCostEventView(row: {
  id: string;
  tenantId: string;
  runId: string;
  stageExecutionId: string | null;
  attempt: number;
  stage: string;
  activityType: string;
  sceneId: string | null;
  model: string | null;
  startedAt: Date;
  durationMs: number | null;
  billedUnits: number;
  unit: string;
  costUsd: number;
  costNis: number;
  charged: string;
  metadata: unknown;
}): CostEventView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    runId: row.runId,
    stageExecutionId: row.stageExecutionId,
    attempt: row.attempt,
    stage: fromPrismaStage(row.stage as never) as StageName,
    activityType: row.activityType as CostEventView["activityType"],
    sceneId: row.sceneId,
    model: row.model,
    startedAt: row.startedAt,
    durationMs: row.durationMs,
    billedUnits: row.billedUnits,
    unit: row.unit as CostEventView["unit"],
    costUsd: row.costUsd,
    costNis: row.costNis,
    charged: row.charged as CostEventView["charged"],
    metadata: (row.metadata as Record<string, unknown>) ?? {}
  };
}

export async function listCostEventsForRun(runId: string) {
  return prisma.costEvent.findMany({
    where: { runId },
    orderBy: { startedAt: "asc" }
  });
}

export async function getRunCostLedger(runId: string): Promise<{ events: CostEventView[]; summary: CostEventSummary }> {
  const rows = await listCostEventsForRun(runId);
  const events = rows.map(rowToCostEventView);
  return { events, summary: summarizeRunCosts(events) };
}
