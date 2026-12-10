import { setPlatformDefaultRenderProfile } from "@studio/shared";
import { afterEach, describe, expect, it } from "vitest";
import { parseHeygenBilling } from "./index.js";
import {
  balanceWarningDay,
  evaluateLowBalance,
  lowBalanceAlertAction,
  lowBalanceEmail,
  parseZernioBalance,
  warnedDayFromMetadata,
  zernioReadingFromFetch
} from "./lowBalance.js";

const ENV_KEYS = [
  "BALANCE_WARN",
  "BALANCE_WARN_TIMEZONE",
  "BALANCE_WARN_HEYGEN_USD",
  "BALANCE_WARN_HEYGEN_CREDITS",
  "BALANCE_WARN_FAL_USD",
  "BALANCE_WARN_RUNWAY_USD",
  "BALANCE_WARN_ZERNIO_USD",
  "BALANCE_WARN_ELEVENLABS_CHARS",
  "RENDER_PROFILE"
] as const;

const saved: Record<string, string | undefined> = {};

function isolateEnv(): void {
  setPlatformDefaultRenderProfile(null);
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("low balance warning", () => {
  it("reads a HeyGen wallet the way GET /v3/users/me returns it and warns under $5", () => {
    isolateEnv();
    process.env.RENDER_PROFILE = "heygen-video";
    const parsed = parseHeygenBilling({
      data: {
        billing_type: "wallet",
        wallet: { currency: "usd", remaining_balance: 0.38 }
      }
    });
    expect(parsed).toMatchObject({ metricType: "BALANCE", value: 0.38, unit: "USD" });
    const decision = evaluateLowBalance(
      { provider: "heygen", ...parsed, healthy: true },
      process.env,
      new Date("2026-12-10T18:00:00.000Z")
    );
    expect(decision).toMatchObject({
      vendorLabel: "HeyGen",
      remaining: 0.38,
      remainingLabel: "$0.38 USD",
      threshold: 5,
      videosRemaining: 0,
      costPerVideoUsd: 0.6,
      videoSeconds: 30,
      day: "2026-12-10"
    });
    const email = lowBalanceEmail(decision!);
    expect(email.subject).toBe("Low balance warning: HeyGen");
    expect(email.text).toContain("$0.38 USD");
    expect(email.text).toContain("$0.60");
    expect(email.text).toContain("about 0 videos");
    expect(email.text).toContain("https://app.heygen.com/settings/billing");
  });

  it("stays quiet when HeyGen can still cover more than the dollar line", () => {
    isolateEnv();
    process.env.RENDER_PROFILE = "heygen-video";
    const parsed = parseHeygenBilling({
      data: { billing_type: "wallet", wallet: { currency: "usd", remaining_balance: 12.4 } }
    });
    expect(evaluateLowBalance({ provider: "heygen", ...parsed, healthy: true })).toBeNull();
  });

  it("warns at $5 even when several videos remain", () => {
    isolateEnv();
    process.env.RENDER_PROFILE = "heygen-video";
    const decision = evaluateLowBalance({
      provider: "heygen",
      metricType: "BALANCE",
      value: 5,
      unit: "USD",
      healthy: true
    });
    expect(decision?.videosRemaining).toBe(8);
    expect(decision?.threshold).toBe(5);
    expect(lowBalanceEmail(decision!).subject).toBe("Low balance warning: HeyGen");
  });

  it("honors BALANCE_WARN_HEYGEN_USD and can be switched off", () => {
    isolateEnv();
    process.env.BALANCE_WARN_HEYGEN_USD = "20";
    expect(
      evaluateLowBalance({
        provider: "heygen",
        metricType: "BALANCE",
        value: 12,
        unit: "USD",
        healthy: true
      })?.threshold
    ).toBe(20);
    process.env.BALANCE_WARN = "0";
    expect(
      evaluateLowBalance({
        provider: "heygen",
        metricType: "BALANCE",
        value: 0.38,
        unit: "USD",
        healthy: true
      })
    ).toBeNull();
  });

  it("treats a Creator subscription with credits left as above the credit line", () => {
    isolateEnv();
    const parsed = parseHeygenBilling({
      data: {
        billing_type: "subscription",
        wallet: null,
        subscription: {
          plan: "creator",
          credits: { premium_credits: { remaining: 1200, resets_at: "2026-12-24T10:40:54Z" }, add_on_credits: { remaining: null } }
        },
        usage_based: null
      }
    });
    expect(parsed).toMatchObject({ metricType: "QUOTA", value: 1200, unit: "credits" });
    expect(evaluateLowBalance({ provider: "heygen", ...parsed, healthy: true })).toBeNull();
  });

  it("warns on a HeyGen credit wallet under the credit line", () => {
    isolateEnv();
    const parsed = parseHeygenBilling({
      data: {
        billing_type: "subscription",
        subscription: { credits: { premium_credits: { remaining: 10 }, add_on_credits: { remaining: 2 } } }
      }
    });
    expect(parsed).toMatchObject({ metricType: "QUOTA", value: 12, unit: "credits" });
    const decision = evaluateLowBalance({ provider: "heygen", ...parsed, healthy: true });
    expect(decision?.threshold).toBe(300);
    expect(decision?.remainingLabel).toBe("12 credits");
    expect(lowBalanceEmail(decision!).subject).toBe("Low balance warning: HeyGen");
  });

  it("warns for fal and Runway dollar balances and ElevenLabs characters", () => {
    isolateEnv();
    expect(
      evaluateLowBalance({ provider: "fal", metricType: "BALANCE", value: 4.25, unit: "USD", healthy: true })?.vendorLabel
    ).toBe("fal.ai");
    expect(
      evaluateLowBalance({ provider: "runway", metricType: "BALANCE", value: 4.25, unit: "USD", healthy: true })
        ?.videosRemaining
    ).toBeGreaterThanOrEqual(0);
    const voices = evaluateLowBalance({
      provider: "elevenlabs",
      metricType: "QUOTA",
      value: 800,
      unit: "characters",
      healthy: true
    });
    expect(voices?.videosRemaining).toBe(1);
    expect(lowBalanceEmail(voices!).text).toContain("450 characters");
    expect(
      evaluateLowBalance({
        provider: "elevenlabs",
        metricType: "QUOTA",
        value: 4501,
        unit: "characters",
        healthy: true
      })
    ).toBeNull();
  });

  it("does not warn when the read failed or the vendor has no balance API", () => {
    isolateEnv();
    expect(
      evaluateLowBalance({ provider: "heygen", metricType: "BALANCE", value: 0.38, unit: "USD", healthy: false })
    ).toBeNull();
    expect(
      evaluateLowBalance({ provider: "gemini", metricType: "SERVICE_HEALTH", value: null, unit: null, healthy: true })
    ).toBeNull();
    expect(
      evaluateLowBalance({ provider: "heygen", metricType: "BALANCE", value: null, unit: "USD", healthy: true })
    ).toBeNull();
  });

  it("sends at most one warning per vendor per Jerusalem day and keeps the alert open", () => {
    expect(balanceWarningDay(new Date("2026-12-10T21:30:00.000Z"), "Asia/Jerusalem")).toBe("2026-12-10");
    expect(balanceWarningDay(new Date("2026-12-10T22:30:00.000Z"), "Asia/Jerusalem")).toBe("2026-12-11");
    expect(warnedDayFromMetadata({ warnedDay: "2026-12-10" })).toBe("2026-12-10");
    expect(warnedDayFromMetadata({})).toBeNull();
    expect(warnedDayFromMetadata(null)).toBeNull();
    isolateEnv();
    process.env.RENDER_PROFILE = "heygen-video";
    const low = evaluateLowBalance(
      { provider: "heygen", metricType: "BALANCE", value: 0.38, unit: "USD", healthy: true },
      process.env,
      new Date("2026-12-10T18:00:00.000Z")
    );
    expect(lowBalanceAlertAction(low, "2026-12-10", true)).toBe("keep_open");
    expect(lowBalanceAlertAction(low, "2026-12-09", true)).toBe("send");
    expect(lowBalanceAlertAction(null, "2026-12-10", true)).toBe("resolve");
    expect(lowBalanceAlertAction(low, "2026-12-10", false)).toBe("leave");
  });
});

describe("Zernio balance", () => {
  it("converts a prepaid spendable balance from cents", () => {
    isolateEnv();
    expect(
      parseZernioBalance({ balanceBilling: true, spendableCents: 138, availableCents: 200, currency: "usd" })
    ).toMatchObject({ applicable: true, value: 1.38, unit: "USD", metricType: "BALANCE" });
    const decision = evaluateLowBalance({
      provider: "zernio",
      metricType: "BALANCE",
      value: 1.38,
      unit: "USD",
      healthy: true
    });
    expect(lowBalanceEmail(decision!).subject).toBe("Low balance warning: Zernio");
  });

  it("ignores a zero credit response that is not prepaid balance billing", () => {
    expect(
      parseZernioBalance({
        recurringCreditRemaining: { amountMinor: 0, currency: "USD" },
        oneTimeCreditRemaining: { amountMinor: 0, currency: "USD" }
      }).applicable
    ).toBe(false);
    expect(parseZernioBalance({ balanceBilling: false, availableCents: 0 }).applicable).toBe(false);
  });

  it("treats an HTTP failure as unhealthy and a plan without a balance as healthy", () => {
    expect(zernioReadingFromFetch({ status: 401, body: {}, url: "https://zernio.com/api/v1/balance" })).toMatchObject({
      healthy: false,
      operationalStatus: "DEGRADED",
      errorCode: "http_401",
      value: null
    });
    expect(
      zernioReadingFromFetch({
        status: 200,
        body: { balanceBilling: false, availableCents: 0 },
        url: "https://zernio.com/api/v1/balance"
      })
    ).toMatchObject({ healthy: true, operationalStatus: "HEALTHY", value: null });
    expect(
      zernioReadingFromFetch({
        status: 200,
        body: { balanceBilling: false, availableCents: 0 },
        url: "https://zernio.com/api/v1/balance"
      }).errorCode
    ).toBeUndefined();
  });

  it("sums v2 credit buckets when they still hold money", () => {
    expect(
      parseZernioBalance({
        data: {
          recurringCreditRemaining: { amountMinor: 840, currency: "USD" },
          oneTimeCreditRemaining: { amountMinor: 160, currency: "USD" }
        }
      })
    ).toMatchObject({ applicable: true, value: 10, unit: "USD" });
  });
});
