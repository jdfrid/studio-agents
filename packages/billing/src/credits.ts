import { prisma } from "@studio/infra-prisma";
import {
  getFreeVideosAllowance,
  getFreeVideosAllowanceForUser,
  getPlatformSettingsSync
} from "./platformSettings.js";
import {
  CREDIT_CORRECTION_ASSET,
  CREDIT_CORRECTION_RENDER,
  CREDIT_LIP_SYNC_SURCHARGE,
  CREDIT_NEW_VIDEO,
  correctionCreditCost,
  creditCostForVideo
} from "@studio/shared";
import { enabledCheckoutPlans, enabledCheckoutPlansByCurrency, isCheckoutEnabled } from "./payments.js";
import { quoteNewRunCost, type NewRunQuote } from "./freeVideoQuote.js";
import {
  CreemCreditsError,
  generationCreditsEnabled,
  reverseCreemTransaction,
  spendGenerationCredits,
  type GenerationSpend
} from "./creemCredits.js";

export { CreemCreditsError };

export class InsufficientCreditsError extends Error {
  readonly required: number;
  readonly available: number;
  constructor(required: number, available: number, detail?: string) {
    super(detail ?? `אין מספיק קרדיטים (נדרש ${required}, זמין ${available})`);
    this.name = "InsufficientCreditsError";
    this.required = required;
    this.available = available;
  }
}

export async function getCreditBalance(userId: string): Promise<number> {
  const last = await prisma.creditLedger.findFirst({
    where: { userId },
    orderBy: { createdAt: "desc" }
  });
  return last?.balanceAfter ?? 0;
}

async function appendLedger(
  userId: string,
  delta: number,
  reason: Parameters<typeof prisma.creditLedger.create>[0]["data"]["reason"],
  runId?: string | null,
  metadata: Record<string, unknown> = {}
): Promise<number> {
  const balance = await getCreditBalance(userId);
  const balanceAfter = Math.round((balance + delta) * 1000) / 1000;
  await prisma.creditLedger.create({
    data: {
      userId,
      runId: runId ?? null,
      delta,
      reason,
      balanceAfter,
      metadata: metadata as object
    }
  });
  return balanceAfter;
}

export function freeVideosPerUser(): number {
  return getPlatformSettingsSync().freeVideosPerUser;
}

export async function getFreeVideosAllowanceAsync(): Promise<number> {
  return getFreeVideosAllowance();
}

export async function getFreeVideosRemaining(userId: string): Promise<number> {
  const allowance = await getFreeVideosAllowanceForUser(userId);
  if (allowance <= 0) return 0;
  const used = await prisma.projectRun.count({ where: { userId } });
  return Math.max(0, allowance - used);
}

export async function quoteNewRun(
  userId: string,
  options?: { preferLipSync?: boolean }
): Promise<NewRunQuote> {
  const [welcomeRemaining, user] = await Promise.all([
    getFreeVideosRemaining(userId),
    prisma.user.findUnique({ where: { id: userId }, select: { goodwillFreeVideos: true } })
  ]);
  return quoteNewRunCost({
    welcomeRemaining,
    goodwillFreeVideos: user?.goodwillFreeVideos ?? 0,
    paidCost: creditCostForVideo(options)
  });
}

export async function creditCostForNewRun(
  userId: string,
  options?: { preferLipSync?: boolean }
): Promise<number> {
  return (await quoteNewRun(userId, options)).cost;
}

export async function getCreateVideoEligibility(userId: string): Promise<{
  credits: number;
  freeVideosRemaining: number;
  canCreateVideo: boolean;
  billingConfigured: boolean;
  checkoutPlans: ReturnType<typeof enabledCheckoutPlans>;
  checkoutPlansByCurrency: ReturnType<typeof enabledCheckoutPlansByCurrency>;
}> {
  const [credits, welcomeRemaining, user] = await Promise.all([
    getCreditBalance(userId),
    getFreeVideosRemaining(userId),
    prisma.user.findUnique({ where: { id: userId }, select: { goodwillFreeVideos: true } })
  ]);
  const freeVideosRemaining = welcomeRemaining + (user?.goodwillFreeVideos ?? 0);
  const canCreateVideo = freeVideosRemaining > 0 || credits >= CREDIT_NEW_VIDEO;
  const checkoutPlansByCurrency = enabledCheckoutPlansByCurrency();
  return {
    credits,
    freeVideosRemaining,
    canCreateVideo,
    billingConfigured: isCheckoutEnabled(),
    checkoutPlans: checkoutPlansByCurrency.ils,
    checkoutPlansByCurrency
  };
}

export async function assertCanStartRun(userId: string, cost?: number): Promise<void> {
  const required = cost ?? (await creditCostForNewRun(userId));
  if (required <= 0) return;
  const balance = await getCreditBalance(userId);
  if (balance < required) throw new InsufficientCreditsError(required, balance);
}

async function creemSpendForCharge(input: {
  userId: string;
  amount: number;
  moderationId?: string | null;
  reference: string;
  idempotencyKey: string;
}): Promise<GenerationSpend | null> {
  if (!generationCreditsEnabled() || input.amount <= 0) return null;
  if (!input.moderationId?.trim()) {
    throw new CreemCreditsError(
      "generation_credits_unavailable",
      "We couldn't reserve generation credits right now. Please try again in a minute. No credits were charged.",
      "moderation_required"
    );
  }
  const internalBalance = await getCreditBalance(input.userId);
  if (internalBalance < input.amount) throw new InsufficientCreditsError(input.amount, internalBalance);
  return spendGenerationCredits({
    userId: input.userId,
    amount: input.amount,
    internalBalance,
    moderationId: input.moderationId,
    reference: input.reference,
    idempotencyKey: input.idempotencyKey
  });
}

function creemMetadata(spend: GenerationSpend | null): Record<string, unknown> {
  if (!spend) return {};
  return {
    creemTransactionId: spend.transactionId,
    creemAccountId: spend.accountId,
    moderationId: spend.moderationId,
    creemCovered: spend.covered
  };
}

async function undoCreemSpend(spend: GenerationSpend | null): Promise<void> {
  if (!spend) return;
  await reverseCreemTransaction(spend.accountId, spend.transactionId).catch((error) => {
    console.error(
      `[creem-credits] reverse failed for ${spend.transactionId}:`,
      error instanceof Error ? error.message : error
    );
  });
}

export async function reserveCredits(
  userId: string,
  runId: string,
  amount = CREDIT_NEW_VIDEO,
  options?: { moderationId?: string | null }
): Promise<void> {
  if (amount <= 0) {
    await prisma.projectRun.update({ where: { id: runId }, data: { creditReserved: 0 } });
    return;
  }
  const creem = await creemSpendForCharge({
    userId,
    amount,
    moderationId: options?.moderationId,
    reference: `run:${runId}`,
    idempotencyKey: `debit:${runId}`
  });
  try {
    await prisma.$transaction(async (tx) => {
      const last = await tx.creditLedger.findFirst({
        where: { userId },
        orderBy: { createdAt: "desc" }
      });
      const balance = last?.balanceAfter ?? 0;
      if (balance < amount) throw new InsufficientCreditsError(amount, balance);
      await tx.creditLedger.create({
        data: {
          userId,
          runId,
          delta: -amount,
          reason: "RUN_RESERVE",
          balanceAfter: Math.round((balance - amount) * 1000) / 1000,
          metadata: { amount, ...creemMetadata(creem) }
        }
      });
      await tx.projectRun.update({
        where: { id: runId },
        data: { creditReserved: amount }
      });
    });
  } catch (error) {
    await undoCreemSpend(creem);
    throw error;
  }
}

export async function commitCredits(runId: string): Promise<void> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId } });
  if (!run?.userId || run.creditReserved <= 0) return;
  const reserved = run.creditReserved;
  await appendLedger(run.userId, 0, "RUN_COMPLETED", runId, { reserved, note: "credit consumed on completion" });
  await prisma.projectRun.update({ where: { id: runId }, data: { creditReserved: 0 } });
}

export async function releaseCredits(runId: string): Promise<void> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId } });
  if (!run?.userId || run.creditReserved <= 0) return;
  await reverseCreemDebitForRun(runId, "RUN_RESERVE");
  const amount = run.creditReserved;
  await appendLedger(run.userId, amount, "RUN_RELEASE", runId, { released: amount });
  await prisma.projectRun.update({ where: { id: runId }, data: { creditReserved: 0 } });
}

/** Undo the Creem debit stored on the latest charge of this kind. Internal credits are handled by the caller. */
export async function reverseCreemDebitForRun(runId: string, reason: "RUN_RESERVE" | "CORRECTION"): Promise<void> {
  const entry = await prisma.creditLedger.findFirst({
    where: { runId, reason, delta: { lt: 0 } },
    orderBy: { createdAt: "desc" }
  });
  const meta = (entry?.metadata ?? null) as {
    creemTransactionId?: unknown;
    creemAccountId?: unknown;
    creemReversed?: unknown;
  } | null;
  if (!entry || !meta || meta.creemReversed === true) return;
  if (typeof meta.creemTransactionId !== "string" || typeof meta.creemAccountId !== "string") return;
  try {
    await reverseCreemTransaction(meta.creemAccountId, meta.creemTransactionId);
    const previous =
      entry.metadata && typeof entry.metadata === "object" && !Array.isArray(entry.metadata) ? entry.metadata : {};
    await prisma.creditLedger.update({
      where: { id: entry.id },
      data: { metadata: { ...previous, creemReversed: true } }
    });
  } catch (error) {
    console.error(
      `[creem-credits] reverse failed for ${meta.creemTransactionId}:`,
      error instanceof Error ? error.message : error
    );
  }
}

/** True if the original run reserved paid credits (free-tier runs return false). */
export async function wasRunChargedCredits(runId: string): Promise<boolean> {
  const reserve = await prisma.creditLedger.findFirst({
    where: { runId, reason: "RUN_RESERVE", delta: { lt: 0 } }
  });
  return Boolean(reserve);
}

/**
 * Correction cost for a completed run. Free if the original video used free allowance
 * (no RUN_RESERVE debit). Mid-pipeline corrections should pass completed=false → 0.
 */
export async function correctionCreditCostForRun(
  runId: string,
  runStatus: string,
  rerunFrom: "asset" | "render" | null | undefined
): Promise<number> {
  if (runStatus !== "COMPLETED") return 0;
  if (!rerunFrom) return 0;
  if (!(await wasRunChargedCredits(runId))) return 0;
  return correctionCreditCost(rerunFrom);
}

export async function chargeCorrectionCredits(
  userId: string,
  runId: string,
  rerunFrom: "asset" | "render" | null | undefined,
  options?: { moderationId?: string | null }
): Promise<number> {
  const cost = correctionCreditCost(rerunFrom);
  if (cost <= 0) return 0;
  const balance = await getCreditBalance(userId);
  if (balance < cost) {
    throw new InsufficientCreditsError(
      cost,
      balance,
      `אין מספיק קרדיטים לתיקון (נדרש ${cost}, זמין ${balance}). ויזואל מחדש = ${CREDIT_CORRECTION_ASSET} קרדיטים, רינדור מחדש = ${CREDIT_CORRECTION_RENDER} קרדיטים. רכוש קרדיטים מהדשבורד.`
    );
  }
  const creem = await creemSpendForCharge({
    userId,
    amount: cost,
    moderationId: options?.moderationId,
    reference: `correction:${runId}`,
    idempotencyKey: `debit:${runId}:correction:${options?.moderationId ?? "none"}`
  });
  try {
    await appendLedger(userId, -cost, "CORRECTION", runId, { rerunFrom, cost, ...creemMetadata(creem) });
  } catch (error) {
    await undoCreemSpend(creem);
    throw error;
  }
  return cost;
}

export async function grantCredits(
  userId: string,
  amount: number,
  reason: "PURCHASE" | "SUBSCRIPTION_GRANT" | "REFUND" | "ADMIN_ADJUST",
  metadata: Record<string, unknown> = {}
): Promise<number> {
  return appendLedger(userId, amount, reason, null, metadata);
}

export async function isRunCompleted(runId: string): Promise<boolean> {
  const run = await prisma.projectRun.findUnique({ where: { id: runId } });
  return run?.status === "COMPLETED";
}

export function correctionCostForCompletedRun(rerunFrom: "asset" | "render" | null | undefined): number {
  if (rerunFrom === "asset") return CREDIT_CORRECTION_ASSET;
  if (rerunFrom === "render") return CREDIT_CORRECTION_RENDER;
  return 0;
}

export {
  CREDIT_NEW_VIDEO,
  CREDIT_CORRECTION_ASSET,
  CREDIT_CORRECTION_RENDER,
  CREDIT_LIP_SYNC_SURCHARGE,
  correctionCreditCost,
  creditCostForVideo
};
