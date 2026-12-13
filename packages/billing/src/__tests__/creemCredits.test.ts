import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CreemCreditsError,
  creemAmount,
  creemBalanceOf,
  creemErrorCode,
  creemShortfall,
  debitCoveringShortfall,
  generationWallet,
  type GenerationWallet
} from "../creemCredits.js";

const previousKey = process.env.CREEM_API_KEY;

afterEach(() => {
  if (previousKey === undefined) delete process.env.CREEM_API_KEY;
  else process.env.CREEM_API_KEY = previousKey;
});

function wallet(overrides: Partial<GenerationWallet> = {}): GenerationWallet & {
  credits: Array<{ amount: string; idempotencyKey: string }>;
  debits: Array<{ amount: string; moderationId: string; idempotencyKey: string }>;
} {
  const credits: Array<{ amount: string; idempotencyKey: string }> = [];
  const debits: Array<{ amount: string; moderationId: string; idempotencyKey: string }> = [];
  return {
    credits,
    debits,
    getBalance: async () => 40,
    credit: async (input) => {
      credits.push(input);
    },
    debit: async (input) => {
      debits.push(input);
      return { id: "cct_1" };
    },
    ...overrides
  };
}

describe("creem credit amounts", () => {
  it("formats amounts and shortfalls", () => {
    expect(creemAmount(40)).toBe("40");
    expect(creemAmount(10.5)).toBe("10.5");
    expect(creemShortfall(10, 40)).toBe(30);
    expect(creemShortfall(40, 40)).toBe(0);
    expect(creemBalanceOf({ balance: "1200" })).toBe(1200);
    expect(creemErrorCode({ error: { code: "insufficient_balance" } })).toBe("insufficient_balance");
  });
});

describe("debitCoveringShortfall", () => {
  it("debits once when the wallet already covers the in-app charge", async () => {
    const fake = wallet();
    const result = await debitCoveringShortfall(fake, {
      amount: 40,
      internalBalance: 40,
      legacySynced: true,
      userId: "user_1",
      moderationId: "mod_1",
      reference: "run:run_1",
      idempotencyKey: "debit:run_1"
    });
    expect(result).toEqual({ transactionId: "cct_1", legacySynced: true, covered: false });
    expect(fake.credits).toEqual([]);
    expect(fake.debits).toEqual([
      { amount: "40", reference: "run:run_1", idempotencyKey: "debit:run_1", moderationId: "mod_1" }
    ]);
  });

  it("aligns a legacy in-app balance once, then debits", async () => {
    let balance = 0;
    const fake = wallet({
      getBalance: async () => balance,
      credit: async (input) => {
        balance += Number(input.amount);
      }
    });
    const result = await debitCoveringShortfall(fake, {
      amount: 40,
      internalBalance: 80,
      legacySynced: false,
      userId: "user_1",
      moderationId: "mod_1",
      reference: "run:run_1",
      idempotencyKey: "debit:run_1"
    });
    expect(result.covered).toBe(false);
    expect(balance).toBe(80);
    expect(fake.debits[0]?.moderationId).toBe("mod_1");
  });

  it("covers only the debit gap when the wallet is still short", async () => {
    let balance = 10;
    const credits: string[] = [];
    const fake = wallet({
      getBalance: async () => balance,
      credit: async (input) => {
        credits.push(input.idempotencyKey);
        balance += Number(input.amount);
      },
      debit: async () => {
        if (balance < 40) {
          throw new CreemCreditsError("insufficient_credits", "short", "insufficient_balance");
        }
        balance -= 40;
        return { id: "cct_2" };
      }
    });
    const result = await debitCoveringShortfall(fake, {
      amount: 40,
      internalBalance: 40,
      legacySynced: true,
      userId: "user_1",
      moderationId: "mod_9",
      reference: "correction:run_1",
      idempotencyKey: "debit:run_1:correction:mod_9"
    });
    expect(result).toMatchObject({ transactionId: "cct_2", covered: true });
    expect(credits).toEqual(["cover:debit:run_1:correction:mod_9"]);
    expect(balance).toBe(0);
  });

  it("does not mint a top-up when Creem cannot be reached", async () => {
    const fake = wallet({
      debit: async () => {
        throw new CreemCreditsError("generation_credits_unavailable", "down", "http_503");
      }
    });
    await expect(
      debitCoveringShortfall(fake, {
        amount: 40,
        internalBalance: 40,
        legacySynced: true,
        userId: "user_1",
        moderationId: "mod_1",
        reference: "run:run_1",
        idempotencyKey: "debit:run_1"
      })
    ).rejects.toMatchObject({ code: "generation_credits_unavailable" });
    expect(fake.credits).toEqual([]);
  });
});

describe("generation wallet HTTP", () => {
  it("debits the generation account with the moderation id on the test API", async () => {
    process.env.CREEM_API_KEY = "creem_test_key";
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: "cct_abc" }), { status: 201 }));
    const tx = await generationWallet("cca_1", fetchImpl).debit({
      amount: "40",
      reference: "run:run_1",
      idempotencyKey: "debit:run_1",
      moderationId: "mod_1"
    });
    expect(tx.id).toBe("cct_abc");
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://test-api.creem.io/v1/customer-credits/accounts/cca_1/debit");
    expect(JSON.parse(String(init.body))).toEqual({
      amount: "40",
      reference: "run:run_1",
      idempotency_key: "debit:run_1",
      moderation_id: "mod_1"
    });
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("creem_test_key");
  });

  it("reports insufficient balance without treating it as a successful debit", async () => {
    process.env.CREEM_API_KEY = "creem_key";
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ error: { code: "insufficient_balance" } }), { status: 409 })
    );
    await expect(
      generationWallet("cca_1", fetchImpl).debit({
        amount: "40",
        reference: "run:run_1",
        idempotencyKey: "debit:run_1",
        moderationId: "mod_1"
      })
    ).rejects.toMatchObject({ creemCode: "insufficient_balance" });
  });
});
