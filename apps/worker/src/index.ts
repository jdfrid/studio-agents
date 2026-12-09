import { Worker, type Job, type WorkerOptions } from "bullmq";
import { STAGE_ORDER, type StageName } from "@studio/shared";
import { refreshPlatformSettingsCache, syncAllSubscriptionGrants } from "@studio/billing";
import { redisConnection, registerAgent, runStage, queueName, DISTRIBUTION_QUEUE_NAME, runDistributionJob, AUTOMATION_QUEUE_NAME, runAutomationJob, ensureAutomationRepeatable, backfillMissingGeminiCosts, classifyStageFailure, recoverStuckRuns, STAGE_TIMEOUTS_MS } from "@studio/orchestrator";
import { briefAgent } from "@studio/agent-brief";
import { scriptAgent } from "@studio/agent-script";
import { audioAgent } from "@studio/agent-audio";
import { assetAgent } from "@studio/agent-asset";
import { packageAgent } from "@studio/agent-package";
import { renderAgent } from "@studio/agent-render";
import { seriesAgent } from "@studio/agent-series";
import { pollProviderMonitors, probeGeminiBillingIfBlocked, recordProviderFailure } from "@studio/providers";

registerAgent(briefAgent);
registerAgent(scriptAgent);
registerAgent(audioAgent);
registerAgent(assetAgent);
registerAgent(packageAgent);
registerAgent(renderAgent);
registerAgent(seriesAgent);

const stageTimeouts: Record<StageName, number> = STAGE_TIMEOUTS_MS;

const workers: Worker[] = [];
let monitorTimer: NodeJS.Timeout | undefined;
let grantTimer: NodeJS.Timeout | undefined;
let watchdogTimer: NodeJS.Timeout | undefined;

async function main() {
  await refreshPlatformSettingsCache();
  const pollMonitors = async () => {
    await pollProviderMonitors();
    // While Gemini is known to be out of funds, a 1-token call tells us the moment credit returns.
    const probe = await probeGeminiBillingIfBlocked();
    // eslint-disable-next-line no-console
    if (probe !== "skipped") console.log(`[billing-probe] gemini ${probe}`);
  };
  await pollMonitors().catch((error) => console.error("Provider monitor poll failed:", error));
  const intervalMs = Math.max(60_000, Number(process.env.PROVIDER_MONITOR_INTERVAL_MS ?? 300_000));
  monitorTimer = setInterval(() => {
    void pollMonitors().catch((error) => {
      // eslint-disable-next-line no-console
      console.error("Provider monitor poll failed:", error);
    });
  }, intervalMs);
  monitorTimer.unref();
  const runWatchdog = () =>
    void recoverStuckRuns()
      .then((r) => {
        if (r.requeued.length || r.failed.length) {
          // eslint-disable-next-line no-console
          console.log(`[watchdog] requeued=${r.requeued.join(",") || "-"} failed=${r.failed.join(",") || "-"}`);
        }
      })
      .catch((error) => {
        // eslint-disable-next-line no-console
        console.error("Stuck-run watchdog failed:", error);
      });
  watchdogTimer = setInterval(runWatchdog, Math.max(60_000, Number(process.env.RUN_WATCHDOG_INTERVAL_MS ?? 300_000)));
  watchdogTimer.unref();
  const syncGrants = () =>
    void syncAllSubscriptionGrants()
      .then((granted) => {
        // eslint-disable-next-line no-console
        if (granted > 0) console.log(`[billing] granted ${granted} monthly subscription credit batch(es)`);
      })
      .catch((error) => {
        // eslint-disable-next-line no-console
        console.error("Subscription credit sync failed:", error);
      });
  syncGrants();
  void backfillMissingGeminiCosts()
    .then((count) => {
      if (count > 0) console.log(`[cost-backfill] stored ${count} missing Gemini charges`);
    })
    .catch((error) => {
      console.error("Gemini cost backfill failed:", error);
    });
  grantTimer = setInterval(syncGrants, 60 * 60_000);
  grantTimer.unref();
  for (const stage of STAGE_ORDER) {
    const w = new Worker(
      queueName(stage),
      async (job: Job<{ runId: string; stage: StageName }>) => {
        const start = Date.now();
        try {
          await runStage(job.data.runId, job.data.stage, {
            attemptsMade: job.attemptsMade,
            maxAttempts: job.opts.attempts ?? 1
          });
        } finally {
          // eslint-disable-next-line no-console
          console.log(`[worker:${stage}] job ${job.id} finished in ${Date.now() - start}ms`);
        }
      },
      {
        connection: redisConnection() as WorkerOptions["connection"],
        concurrency: stage === "render" ? 1 : 2,
        // Hailuo/Veo clips can take many minutes; renew lock so long jobs are not marked stalled.
        lockDuration: stageTimeouts[stage],
        stalledInterval: Math.min(60_000, Math.max(15_000, Math.floor(stageTimeouts[stage] / 20))),
        maxStalledCount: 2
      }
    );
    workers.push(w);
    w.on("failed", (job, err) => {
      // eslint-disable-next-line no-console
      console.error(`[worker:${stage}] job ${job?.id ?? "?"} failed:`, err);
      const classified = classifyStageFailure(err);
      // Bad model output or a blocked prompt says nothing about the provider's health.
      if (classified.code === "validation_failure" || classified.code === "content_blocked") return;
      void recordProviderFailure({
        provider: classified.provider,
        code: classified.code,
        message: err.message,
        sourceEvent: `worker:${stage}`
      }).catch(() => undefined);
    });
    w.on("error", (err) => {
      // eslint-disable-next-line no-console
      console.error(`[worker:${stage}] error:`, err);
    });
    // eslint-disable-next-line no-console
    console.log(`Worker started for queue: ${queueName(stage)}`);
  }

  const distributionWorker = new Worker(
    DISTRIBUTION_QUEUE_NAME,
    async (job: Job<{ publishJobId: string; poll?: boolean; comment?: boolean }>) => {
      await runDistributionJob(job.data.publishJobId, {
        poll: Boolean(job.data.poll),
        comment: Boolean(job.data.comment)
      });
    },
    {
      connection: redisConnection() as WorkerOptions["connection"],
      concurrency: 2,
      lockDuration: 15 * 60_000,
      stalledInterval: 60_000,
      maxStalledCount: 2
    }
  );
  workers.push(distributionWorker);
  distributionWorker.on("failed", (job, err) => {
    // eslint-disable-next-line no-console
    console.error(`[worker:distribution] job ${job?.id ?? "?"} failed:`, err);
  });
  // eslint-disable-next-line no-console
  console.log(`Worker started for queue: ${DISTRIBUTION_QUEUE_NAME}`);

  await ensureAutomationRepeatable().catch((error) => {
    // eslint-disable-next-line no-console
    console.error("Failed to register automation tick:", error);
  });
  const automationWorker = new Worker(
    AUTOMATION_QUEUE_NAME,
    async (job: Job<{ type: string }>) => {
      await runAutomationJob(job.data as Parameters<typeof runAutomationJob>[0]);
    },
    {
      connection: redisConnection() as WorkerOptions["connection"],
      concurrency: 1,
      lockDuration: 15 * 60_000,
      stalledInterval: 60_000,
      maxStalledCount: 2
    }
  );
  workers.push(automationWorker);
  automationWorker.on("failed", (job, err) => {
    // eslint-disable-next-line no-console
    console.error(`[worker:automation] job ${job?.id ?? "?"} failed:`, err);
  });
  // eslint-disable-next-line no-console
  console.log(`Worker started for queue: ${AUTOMATION_QUEUE_NAME}`);
}

void main().catch((err) => {
  console.error("Worker startup failed:", err);
  process.exit(1);
});
async function shutdown() {
  // eslint-disable-next-line no-console
  console.log("Shutting down workers...");
  if (monitorTimer) clearInterval(monitorTimer);
  if (grantTimer) clearInterval(grantTimer);
  if (watchdogTimer) clearInterval(watchdogTimer);
  await Promise.all(workers.map((w) => w.close()));
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
