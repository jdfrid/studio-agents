import { quoteStandardVideo, setPlatformDefaultRenderProfile } from "@studio/shared";
import { afterEach, describe, expect, it } from "vitest";
import { buildVendorStatus, zonedMonthStart, type VendorReading } from "./vendorStatus.js";

const NOW = new Date("2026-12-13T12:00:00.000Z");

const quote = quoteStandardVideo({
  renderProfileId: "heygen-video",
  budgetMode: false,
  musicModel: "lyria-3-clip-preview",
  now: NOW
});

function reading(partial: Partial<VendorReading> & Pick<VendorReading, "provider">): VendorReading {
  return {
    configured: true,
    healthy: true,
    metricType: "BALANCE",
    value: null,
    unit: null,
    lastCheckedAt: "2026-12-13T11:55:00.000Z",
    errorCode: null,
    errorMessage: null,
    billingFailure: false,
    ...partial
  };
}

afterEach(() => {
  setPlatformDefaultRenderProfile(null);
});

describe("buildVendorStatus", () => {
  it("counts HeyGen videos from the active quote and names HeyGen as the bottleneck", () => {
    setPlatformDefaultRenderProfile("heygen-video");
    const report = buildVendorStatus({
      quote,
      now: NOW,
      monthSpendUsd: { gemini: 3.5, gcs: 0.2 },
      readings: [
        reading({ provider: "heygen", value: 10, unit: "USD", metricType: "BALANCE" }),
        reading({ provider: "fal", value: 40, unit: "USD" }),
        reading({ provider: "gemini", metricType: "SERVICE_HEALTH", value: 1, unit: null }),
        reading({ provider: "gcs", metricType: "SERVICE_HEALTH", value: null }),
        reading({
          provider: "elevenlabs",
          metricType: "QUOTA",
          value: 900,
          unit: "characters",
          characterLimit: 1000,
          characterCount: 100
        })
      ]
    });

    const heygen = report.vendors.find((vendor) => vendor.provider === "heygen");
    const gemini = report.vendors.find((vendor) => vendor.provider === "gemini");
    const gcs = report.vendors.find((vendor) => vendor.provider === "gcs");
    const voices = report.vendors.find((vendor) => vendor.provider === "elevenlabs");
    const hetzner = report.vendors.find((vendor) => vendor.provider === "hetzner");

    expect(heygen).toMatchObject({
      status: "ok",
      alertLevel: "ok",
      monitorTile: true,
      warningThreshold: 5,
      criticalThreshold: 0,
      thresholdUnit: "usd",
      balanceSource: "live",
      balance: 10,
      noBalanceApi: false,
      videosLeft: 20,
      operationsUnit: "video_seconds"
    });
    expect(heygen?.operationsLeft).toBe(500);
    expect(gemini).toMatchObject({
      status: "no_balance",
      alertLevel: "unknown",
      monitorTile: false,
      warningThreshold: null,
      balance: null,
      noBalanceApi: true,
      balanceSource: "ledger",
      videosLeft: null,
      monthSpendUsd: 3.5
    });
    expect(gcs?.noBalanceApi).toBe(true);
    expect(gcs?.balance).toBeNull();
    expect(voices).toMatchObject({
      operationsLeft: 2,
      operationsUnit: "narrations",
      videosLeft: null,
      alertLevel: "low",
      warningThreshold: 4500,
      thresholdUnit: "characters"
    });
    expect(hetzner).toMatchObject({
      status: "no_balance",
      balance: null,
      ledgerTracked: false,
      monthSpendUsd: null
    });
    expect(report.vendors.some((vendor) => vendor.provider === "openai")).toBe(false);
    expect(report.summary.videosRemaining).toBe(20);
    expect(report.summary.bottleneckProvider).toBe("heygen");
    expect(report.summary.headline).toBe(
      "Production can make about 20 more videos; the bottleneck is HeyGen."
    );
    expect(report.summary.unknownBalanceProviders).toEqual(expect.arrayContaining(["gemini", "gcs"]));
    expect(report.summary.caveat).toContain("No balance API");
    expect(report.thresholds).toEqual(
      expect.arrayContaining([
        { provider: "heygen", unit: "usd", warning: 5, critical: 0 },
        { provider: "elevenlabs", unit: "characters", warning: 4500, critical: 0 }
      ])
    );
  });

  it("warns when HeyGen is under the dollar line but can still cover a video", () => {
    const report = buildVendorStatus({
      quote,
      now: NOW,
      readings: [
        reading({ provider: "heygen", value: 4, unit: "USD" }),
        reading({ provider: "gemini", metricType: "SERVICE_HEALTH", value: null }),
        reading({ provider: "gcs", metricType: "SERVICE_HEALTH", value: null })
      ]
    });
    const heygen = report.vendors.find((vendor) => vendor.provider === "heygen");
    expect(heygen?.status).toBe("low");
    expect(heygen?.alertLevel).toBe("low");
    expect(heygen?.videosLeft).toBe(8);
    expect(report.summary.videosRemaining).toBe(8);
    expect(report.summary.bottleneckProvider).toBe("heygen");
  });

  it("blocks production when HeyGen cannot cover one video", () => {
    const report = buildVendorStatus({
      quote,
      now: NOW,
      readings: [
        reading({ provider: "heygen", value: 0.4, unit: "USD" }),
        reading({ provider: "gemini", metricType: "SERVICE_HEALTH", value: null }),
        reading({ provider: "gcs", metricType: "SERVICE_HEALTH", value: null })
      ]
    });
    const heygen = report.vendors.find((vendor) => vendor.provider === "heygen");
    expect(heygen?.status).toBe("blocked");
    expect(heygen?.alertLevel).toBe("low");
    expect(report.summary.videosRemaining).toBe(0);
    expect(report.summary.headline).toBe(
      "Production can make about 0 more videos; the bottleneck is HeyGen."
    );
  });

  it("does not turn a failed check into a balance", () => {
    const report = buildVendorStatus({
      quote,
      now: NOW,
      readings: [
        reading({
          provider: "heygen",
          healthy: false,
          value: 50,
          unit: "USD",
          errorMessage: "HeyGen request failed (HTTP 401)"
        }),
        reading({ provider: "gemini", metricType: "SERVICE_HEALTH", value: null }),
        reading({ provider: "gcs", metricType: "SERVICE_HEALTH", value: null })
      ]
    });
    const heygen = report.vendors.find((vendor) => vendor.provider === "heygen");
    expect(heygen?.status).toBe("check_failed");
    expect(heygen?.alertLevel).toBe("unknown");
    expect(heygen?.balance).toBeNull();
    expect(heygen?.warningThreshold).toBe(5);
    expect(report.summary.videosRemaining).toBe(0);
    expect(report.summary.bottleneckProvider).toBe("heygen");
  });

  it("blocks on a recent Gemini billing failure without inventing a balance", () => {
    const report = buildVendorStatus({
      quote,
      now: NOW,
      readings: [
        reading({ provider: "heygen", value: 10, unit: "USD" }),
        reading({ provider: "gemini", metricType: "SERVICE_HEALTH", value: null, billingFailure: true }),
        reading({ provider: "gcs", metricType: "SERVICE_HEALTH", value: null })
      ]
    });
    expect(report.vendors.find((vendor) => vendor.provider === "gemini")).toMatchObject({
      status: "blocked",
      alertLevel: "critical",
      balance: null,
      warningThreshold: null
    });
    expect(report.summary.videosRemaining).toBe(0);
    expect(report.summary.bottleneckProvider).toBe("gemini");
  });

  it("marks a missing active video key as blocked", () => {
    const report = buildVendorStatus({
      quote,
      now: NOW,
      readings: [
        reading({ provider: "heygen", configured: false, value: null }),
        reading({ provider: "gemini", metricType: "SERVICE_HEALTH", value: null }),
        reading({ provider: "gcs", metricType: "SERVICE_HEALTH", value: null })
      ]
    });
    const heygen = report.vendors.find((vendor) => vendor.provider === "heygen");
    expect(heygen?.status).toBe("blocked");
    expect(heygen?.alertLevel).toBe("unknown");
    expect(report.summary.videosRemaining).toBe(0);
  });

  it("treats an empty character balance as critical even when the vendor is optional", () => {
    const report = buildVendorStatus({
      quote,
      now: NOW,
      readings: [
        reading({ provider: "heygen", value: 10, unit: "USD" }),
        reading({ provider: "elevenlabs", metricType: "QUOTA", value: 0, unit: "characters" }),
        reading({ provider: "gemini", metricType: "SERVICE_HEALTH", value: null }),
        reading({ provider: "gcs", metricType: "SERVICE_HEALTH", value: null })
      ]
    });
    expect(report.vendors.find((vendor) => vendor.provider === "elevenlabs")).toMatchObject({
      alertLevel: "critical",
      balance: 0,
      warningThreshold: 4500
    });
  });

  it("does not mark a balance low while it is still above the published warning", () => {
    const report = buildVendorStatus({
      quote,
      now: NOW,
      env: { BALANCE_WARN_ELEVENLABS_CHARS: "100", BALANCE_WARN_HEYGEN_USD: "0.1" },
      readings: [
        reading({ provider: "heygen", value: 0.4, unit: "USD" }),
        reading({ provider: "elevenlabs", metricType: "QUOTA", value: 1000, unit: "characters" }),
        reading({ provider: "gemini", metricType: "SERVICE_HEALTH", value: null }),
        reading({ provider: "gcs", metricType: "SERVICE_HEALTH", value: null })
      ]
    });
    const voices = report.vendors.find((vendor) => vendor.provider === "elevenlabs");
    const heygen = report.vendors.find((vendor) => vendor.provider === "heygen");
    expect(voices).toMatchObject({
      status: "low",
      alertLevel: "ok",
      balance: 1000,
      warningThreshold: 100,
      operationsLeft: 2
    });
    expect(heygen).toMatchObject({
      status: "blocked",
      alertLevel: "ok",
      balance: 0.4,
      warningThreshold: 0.1
    });
  });

  it("uses BALANCE_WARN_HEYGEN_USD from the environment passed in", () => {
    const report = buildVendorStatus({
      quote,
      now: NOW,
      env: { BALANCE_WARN_HEYGEN_USD: "20" },
      readings: [
        reading({ provider: "heygen", value: 10, unit: "USD" }),
        reading({ provider: "gemini", metricType: "SERVICE_HEALTH", value: null }),
        reading({ provider: "gcs", metricType: "SERVICE_HEALTH", value: null })
      ]
    });
    expect(report.vendors.find((vendor) => vendor.provider === "heygen")).toMatchObject({
      status: "low",
      alertLevel: "low",
      warningThreshold: 20
    });
  });
});

describe("zonedMonthStart", () => {
  it("returns the first of the month in Asia/Jerusalem", () => {
    expect(zonedMonthStart(new Date("2026-12-13T12:00:00.000Z"), "Asia/Jerusalem").toISOString()).toBe(
      "2026-11-30T22:00:00.000Z"
    );
  });
});
