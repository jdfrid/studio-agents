import { prisma } from "@studio/infra-prisma";
import type { StageName } from "@studio/shared";
import { enqueueStage, hasLiveStageJob, STAGE_TIMEOUTS_MS } from "./queue.js";
import { audit, recordStageError, setRunStatus } from "./runService.js";
import { fromPrismaStage } from "./stageMap.js";

/** Extra automatic requeues the watchdog may do per stage before it gives up and fails the run. */
const MAX_WATCHDOG_ATTEMPTS: Partial<Record<StageName, number>> = { render: 2, asset: 2 };
const DEFAULT_MAX_ATTEMPTS = 5;
const QUEUED_GRACE_MS = 15 * 60_000;
const RUNNING_GRACE_MS = 10 * 60_000;

export interface WatchdogResult {
  requeued: string[];
  failed: string[];
}

function stuckError(stage: StageName, minutes: number): string {
  return JSON.stringify({
    v: 1,
    friendly:
      "ההפקה נתקעה ולא הסתיימה. החזרנו לכם סרטון חינם — אפשר ליצור את הסרטון מחדש.",
    raw: `watchdog: stage ${stage} made no progress for ${minutes} minutes and has no live queue job`,
    kind: "unknown",
    httpStatus: null,
    quotaHint: null
  });
}

/**
 * Find runs whose current stage stopped moving (worker restart, lost queue job, crashed process)
 * and either put the stage back on the queue or, after repeated tries, fail the run so the
 * customer gets their free video back instead of a spinner that never ends.
 */
export async function recoverStuckRuns(now = new Date()): Promise<WatchdogResult> {
  const result: WatchdogResult = { requeued: [], failed: [] };
  const runs = await prisma.projectRun.findMany({
    where: { status: "RUNNING", updatedAt: { lt: new Date(now.getTime() - 5 * 60_000) } },
    include: { stages: true },
    take: 100
  });
  for (const run of runs) {
    const current = run.stages.find((s) => s.stage === run.currentStage);
    if (!current) continue;
    const stage = fromPrismaStage(current.stage) as StageName;
    const timeout = STAGE_TIMEOUTS_MS[stage] ?? 600_000;
    const since = (current.status === "RUNNING" ? current.startedAt : current.updatedAt) ?? current.updatedAt;
    const idleMs = now.getTime() - since.getTime();
    const stuck =
      (current.status === "RUNNING" && idleMs > timeout * 2 + RUNNING_GRACE_MS) ||
      ((current.status === "QUEUED" || current.status === "PENDING") && idleMs > QUEUED_GRACE_MS);
    if (!stuck) continue;
    if (await hasLiveStageJob(run.id, stage).catch(() => true)) continue;

    const minutes = Math.round(idleMs / 60_000);
    const maxAttempts = MAX_WATCHDOG_ATTEMPTS[stage] ?? DEFAULT_MAX_ATTEMPTS;
    if (current.attempts < maxAttempts) {
      await prisma.stageExecution.update({
        where: { id: current.id },
        data: { status: "QUEUED" }
      });
      await prisma.projectRun.update({ where: { id: run.id }, data: { status: "RUNNING" } });
      await enqueueStage(stage, { runId: run.id, stage });
      await audit(run.tenantId, "watchdog_requeued", "StageExecution", current.id, {
        stage,
        idleMinutes: minutes,
        attempts: current.attempts
      });
      result.requeued.push(run.id);
    } else {
      await recordStageError(current.id, stuckError(stage, minutes));
      await setRunStatus(run.id, "FAILED", stage);
      await audit(run.tenantId, "watchdog_failed", "StageExecution", current.id, {
        stage,
        idleMinutes: minutes,
        attempts: current.attempts
      });
      result.failed.push(run.id);
    }
  }
  return result;
}
