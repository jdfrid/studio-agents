/**
 * Creem Customer Credits for the moderated "generation" wallet.
 * Docs: https://docs.creem.io/merchant-of-record/account-reviews/gen-ai-technical-integration-guide
 *
 * Purchases of products with AI generation credits land in this wallet by themselves.
 * This module does not grant those purchased credits again. It debits the same amount
 * the in-app ledger charges for a generation, and reverses that debit if the charge is undone.
 */

import { prisma } from "@studio/infra-prisma";

export class CreemCreditsError extends Error {
  constructor(
    readonly code: "insufficient_credits" | "generation_credits_unavailable",
    message: string,
    readonly creemCode?: string
  ) {
    super(message);
    this.name = "CreemCreditsError";
  }
}

export const GENERATION_CREDITS_UNAVAILABLE =
  "We couldn't reserve generation credits right now. Please try again in a minute. No credits were charged.";

type Obj = Record<string, unknown>;
const asObj = (value: unknown): Obj | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : undefined;

export function generationCreditsEnabled(): boolean {
  return Boolean(process.env.CREEM_API_KEY?.trim());
}

function apiBase(key: string): string {
  return key.startsWith("creem_test_") ? "https://test-api.creem.io" : "https://api.creem.io";
}

/** Creem amounts are strings. Whole credits stay integers; otherwise up to 3 decimal places. */
export function creemAmount(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new CreemCreditsError("generation_credits_unavailable", "invalid_credit_amount");
  }
  const rounded = Math.round(amount * 1000) / 1000;
  return String(rounded);
}

export function creemShortfall(balance: number, needed: number): number {
  if (!Number.isFinite(balance) || !Number.isFinite(needed)) return 0;
  const gap = Math.round((needed - balance) * 1000) / 1000;
  return gap > 0 ? gap : 0;
}

export function creemErrorCode(json: unknown): string | null {
  const obj = asObj(json);
  if (!obj) return null;
  if (typeof obj.code === "string") return obj.code;
  const nested = asObj(obj.error);
  return typeof nested?.code === "string" ? nested.code : null;
}

export function creemBalanceOf(json: unknown): number {
  const obj = asObj(json);
  const raw = obj?.balance ?? obj?.amount;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) {
    throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, "bad_balance");
  }
  return n;
}

function rowsOf(json: unknown): Obj[] {
  if (Array.isArray(json)) return json.filter((row): row is Obj => Boolean(asObj(row)));
  const obj = asObj(json);
  const data = obj?.data ?? obj?.items;
  return Array.isArray(data) ? data.filter((row): row is Obj => Boolean(asObj(row))) : [];
}

export type GenerationWallet = {
  getBalance(): Promise<number>;
  credit(input: { amount: string; reference: string; idempotencyKey: string }): Promise<void>;
  debit(input: {
    amount: string;
    reference: string;
    idempotencyKey: string;
    moderationId: string;
  }): Promise<{ id: string }>;
};

export type DebitCoverResult = {
  transactionId: string;
  legacySynced: true;
  covered: boolean;
};

/**
 * Debit `amount` from the generation wallet.
 * Once per user, top the wallet up to the in-app balance (credits already granted here).
 * If this debit is still short, credit only that gap and debit once. The in-app ledger
 * is charged separately for the same amount — this does not add a second user-facing fee.
 */
export async function debitCoveringShortfall(
  wallet: GenerationWallet,
  input: {
    amount: number;
    internalBalance: number;
    legacySynced: boolean;
    userId: string;
    moderationId: string;
    reference: string;
    idempotencyKey: string;
  }
): Promise<DebitCoverResult> {
  const amount = creemAmount(input.amount);
  let balance = await wallet.getBalance();
  if (!input.legacySynced) {
    const gap = creemShortfall(balance, input.internalBalance);
    if (gap > 0) {
      await wallet.credit({
        amount: creemAmount(gap),
        reference: `legacy:${input.userId}`,
        idempotencyKey: `legacy-sync:${input.userId}`
      });
      balance = await wallet.getBalance();
    }
  }

  const debitInput = {
    amount,
    reference: input.reference,
    idempotencyKey: input.idempotencyKey,
    moderationId: input.moderationId
  };
  try {
    const tx = await wallet.debit(debitInput);
    return { transactionId: tx.id, legacySynced: true, covered: false };
  } catch (error) {
    if (!(error instanceof CreemCreditsError) || error.creemCode !== "insufficient_balance") throw error;
    const fresh = await wallet.getBalance();
    const cover = creemShortfall(fresh, input.amount);
    if (cover <= 0) {
      throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, error.creemCode);
    }
    await wallet.credit({
      amount: creemAmount(cover),
      reference: `cover:${input.idempotencyKey}`,
      idempotencyKey: `cover:${input.idempotencyKey}`
    });
    const tx = await wallet.debit(debitInput);
    return { transactionId: tx.id, legacySynced: true, covered: true };
  }
}

type FetchResult = { status: number; json: unknown };

async function creemFetch(
  path: string,
  init: { method: string; body?: unknown },
  fetchImpl: typeof fetch
): Promise<FetchResult> {
  const key = process.env.CREEM_API_KEY?.trim();
  if (!key) throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, "no_key");
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetchImpl(`${apiBase(key)}${path}`, {
        method: init.method,
        headers: { "x-api-key": key, "content-type": "application/json" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(15_000)
      });
      const text = await res.text();
      let json: unknown = null;
      if (text) {
        try {
          json = JSON.parse(text) as unknown;
        } catch {
          json = null;
        }
      }
      if (res.status >= 500) {
        last = new Error(`creem_http_${res.status}`);
        continue;
      }
      return { status: res.status, json };
    } catch (error) {
      if (error instanceof CreemCreditsError) throw error;
      last = error;
    }
  }
  const detail = last instanceof Error ? last.message : "creem_unreachable";
  throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, detail);
}

function transactionId(json: unknown): string {
  const id = asObj(json)?.id;
  if (typeof id !== "string" || !id) {
    throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, "missing_transaction");
  }
  return id;
}

export function generationWallet(accountId: string, fetchImpl: typeof fetch = fetch): GenerationWallet {
  const base = `/v1/customer-credits/accounts/${encodeURIComponent(accountId)}`;
  return {
    async getBalance() {
      const res = await creemFetch(`${base}/balance`, { method: "GET" }, fetchImpl);
      if (res.status === 404) {
        throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, "not_found");
      }
      if (res.status < 200 || res.status >= 300) {
        throw new CreemCreditsError(
          "generation_credits_unavailable",
          GENERATION_CREDITS_UNAVAILABLE,
          creemErrorCode(res.json) ?? `http_${res.status}`
        );
      }
      return creemBalanceOf(res.json);
    },
    async credit(input) {
      const res = await creemFetch(
        `${base}/credit`,
        {
          method: "POST",
          body: { amount: input.amount, reference: input.reference, idempotency_key: input.idempotencyKey }
        },
        fetchImpl
      );
      if (res.status < 200 || res.status >= 300) {
        throw new CreemCreditsError(
          "generation_credits_unavailable",
          GENERATION_CREDITS_UNAVAILABLE,
          creemErrorCode(res.json) ?? `http_${res.status}`
        );
      }
    },
    async debit(input) {
      const res = await creemFetch(
        `${base}/debit`,
        {
          method: "POST",
          body: {
            amount: input.amount,
            reference: input.reference,
            idempotency_key: input.idempotencyKey,
            moderation_id: input.moderationId
          }
        },
        fetchImpl
      );
      if (res.status === 404) {
        throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, "not_found");
      }
      const code = creemErrorCode(res.json);
      if (code === "insufficient_balance") {
        throw new CreemCreditsError("insufficient_credits", GENERATION_CREDITS_UNAVAILABLE, "insufficient_balance");
      }
      if (res.status < 200 || res.status >= 300) {
        throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, code ?? `http_${res.status}`);
      }
      return { id: transactionId(res.json) };
    }
  };
}

export async function reverseCreemTransaction(
  accountId: string,
  transactionIdToReverse: string,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  if (!generationCreditsEnabled()) return;
  const res = await creemFetch(
    `/v1/customer-credits/accounts/${encodeURIComponent(accountId)}/reverse`,
    { method: "POST", body: { transaction_id: transactionIdToReverse } },
    fetchImpl
  );
  if (res.status >= 200 && res.status < 300) return;
  throw new CreemCreditsError(
    "generation_credits_unavailable",
    GENERATION_CREDITS_UNAVAILABLE,
    creemErrorCode(res.json) ?? `http_${res.status}`
  );
}

type WalletUser = {
  id: string;
  email: string;
  name: string | null;
  creemCustomerId: string | null;
  creemGenerationAccountId: string | null;
};

function customerIdOf(json: unknown): string | null {
  const obj = asObj(json);
  const id = obj?.id ?? obj?.customer_id ?? asObj(obj?.customer)?.id ?? asObj(obj?.error)?.customer_id;
  return typeof id === "string" && id.startsWith("cust_") ? id : null;
}

async function findCustomerByEmail(email: string, fetchImpl: typeof fetch): Promise<string | null> {
  const res = await creemFetch(`/v1/customers?email=${encodeURIComponent(email)}`, { method: "GET" }, fetchImpl);
  if (res.status < 200 || res.status >= 300) return null;
  const match = rowsOf(res.json).find((row) => {
    const rowEmail = typeof row.email === "string" ? row.email.trim().toLowerCase() : "";
    return !rowEmail || rowEmail === email.trim().toLowerCase();
  });
  return typeof match?.id === "string" && match.id.startsWith("cust_") ? match.id : customerIdOf(res.json);
}

async function ensureCustomer(user: WalletUser, fetchImpl: typeof fetch): Promise<string> {
  if (user.creemCustomerId?.startsWith("cust_")) return user.creemCustomerId;
  const res = await creemFetch(
    "/v1/customers",
    {
      method: "POST",
      body: {
        email: user.email,
        ...(user.name?.trim() ? { name: user.name.trim() } : {}),
        external_id: user.id
      }
    },
    fetchImpl
  );
  const created = customerIdOf(res.json);
  if (res.status >= 200 && res.status < 300 && created) return created;
  const existing = created ?? (await findCustomerByEmail(user.email, fetchImpl));
  if (existing) return existing;
  throw new CreemCreditsError(
    "generation_credits_unavailable",
    GENERATION_CREDITS_UNAVAILABLE,
    creemErrorCode(res.json) ?? `customer_http_${res.status}`
  );
}

async function ensureGenerationAccount(customerId: string, fetchImpl: typeof fetch): Promise<string> {
  const listed = await creemFetch(
    `/v1/customer-credits/accounts?customer_id=${encodeURIComponent(customerId)}&limit=100`,
    { method: "GET" },
    fetchImpl
  );
  if (listed.status >= 200 && listed.status < 300) {
    const found = rowsOf(listed.json).find((row) => String(row.name ?? "").trim().toLowerCase() === "generation");
    if (typeof found?.id === "string" && found.id.startsWith("cca_")) return found.id;
  }
  const created = await creemFetch(
    "/v1/customer-credits/accounts",
    {
      method: "POST",
      body: { customer_id: customerId, name: "generation", unit_label: "credits" }
    },
    fetchImpl
  );
  const id = asObj(created.json)?.id;
  if (created.status >= 200 && created.status < 300 && typeof id === "string" && id.startsWith("cca_")) return id;
  const again = await creemFetch(
    `/v1/customer-credits/accounts?customer_id=${encodeURIComponent(customerId)}&limit=100`,
    { method: "GET" },
    fetchImpl
  );
  const found = rowsOf(again.json).find((row) => String(row.name ?? "").trim().toLowerCase() === "generation");
  if (typeof found?.id === "string" && found.id.startsWith("cca_")) return found.id;
  throw new CreemCreditsError(
    "generation_credits_unavailable",
    GENERATION_CREDITS_UNAVAILABLE,
    creemErrorCode(created.json) ?? `account_http_${created.status}`
  );
}

export async function ensureCreemGenerationWallet(
  user: WalletUser,
  fetchImpl: typeof fetch = fetch
): Promise<{ customerId: string; accountId: string }> {
  if (!generationCreditsEnabled()) {
    throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, "no_key");
  }
  let customerId = user.creemCustomerId;
  let accountId = user.creemGenerationAccountId;
  if (!customerId?.startsWith("cust_")) customerId = await ensureCustomer(user, fetchImpl);
  if (!accountId?.startsWith("cca_")) accountId = await ensureGenerationAccount(customerId, fetchImpl);
  if (customerId !== user.creemCustomerId || accountId !== user.creemGenerationAccountId) {
    await prisma.user.update({
      where: { id: user.id },
      data: { creemCustomerId: customerId, creemGenerationAccountId: accountId }
    });
  }
  return { customerId, accountId };
}

export type GenerationSpend = {
  transactionId: string;
  accountId: string;
  moderationId: string;
  covered: boolean;
};

/** Debit the user's generation wallet by the same amount the in-app ledger is about to charge. */
export async function spendGenerationCredits(input: {
  userId: string;
  amount: number;
  internalBalance: number;
  moderationId: string;
  reference: string;
  idempotencyKey: string;
  fetchImpl?: typeof fetch;
}): Promise<GenerationSpend> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: {
      id: true,
      email: true,
      name: true,
      creemCustomerId: true,
      creemGenerationAccountId: true,
      creemLegacySynced: true
    }
  });
  if (!user) throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, "user_missing");
  if (!input.moderationId.trim()) {
    throw new CreemCreditsError("generation_credits_unavailable", GENERATION_CREDITS_UNAVAILABLE, "moderation_required");
  }

  const debitOnce = async (legacySynced: boolean, accountId: string) => {
    const result = await debitCoveringShortfall(generationWallet(accountId, fetchImpl), {
      amount: input.amount,
      internalBalance: input.internalBalance,
      legacySynced,
      userId: user.id,
      moderationId: input.moderationId.trim(),
      reference: input.reference,
      idempotencyKey: input.idempotencyKey
    });
    if (!user.creemLegacySynced) {
      await prisma.user.update({ where: { id: user.id }, data: { creemLegacySynced: true } });
      user.creemLegacySynced = true;
    }
    if (result.covered) {
      console.warn(
        `[creem-credits] topped up ${user.id} so a generation debit could match the in-app charge ${input.idempotencyKey}`
      );
    }
    return result;
  };

  let wallet = await ensureCreemGenerationWallet(user, fetchImpl);
  try {
    const result = await debitOnce(user.creemLegacySynced, wallet.accountId);
    return {
      transactionId: result.transactionId,
      accountId: wallet.accountId,
      moderationId: input.moderationId.trim(),
      covered: result.covered
    };
  } catch (error) {
    if (!(error instanceof CreemCreditsError) || error.creemCode !== "not_found") throw error;
    await prisma.user.update({
      where: { id: user.id },
      data: { creemGenerationAccountId: null }
    });
    user.creemGenerationAccountId = null;
    wallet = await ensureCreemGenerationWallet(user, fetchImpl);
    const result = await debitOnce(user.creemLegacySynced, wallet.accountId);
    return {
      transactionId: result.transactionId,
      accountId: wallet.accountId,
      moderationId: input.moderationId.trim(),
      covered: result.covered
    };
  }
}
