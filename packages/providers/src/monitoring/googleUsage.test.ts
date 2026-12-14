import { describe, expect, it } from "vitest";
import {
  decideGoogleTile,
  moneyAmount,
  parseBigQueryNetCost,
  parseBudgetUsd,
  parseCredits,
  parseQuotaHeadroom,
  quotaExceeded
} from "./googleUsage.js";

const money = (units: string) => ({ currencyCode: "USD", units, nanos: 0 });

describe("google usage parsers", () => {
  it("reads Cloud Billing credit money", () => {
    expect(moneyAmount({ units: "12", nanos: 500_000_000 })).toBe(12.5);
    expect(
      parseCredits({
        credits: [{ remainingAmount: money("25"), originalAmount: money("100") }]
      })
    ).toEqual({ remaining: 25, original: 100 });
  });

  it("reads a named budget and a BigQuery net cost", () => {
    expect(
      parseBudgetUsd(
        {
          budgets: [
            { displayName: "Other", amount: { specifiedAmount: money("5") } },
            { displayName: "Reelmino", amount: { specifiedAmount: money("40") } }
          ]
        },
        "Reelmino"
      )
    ).toBe(40);
    expect(parseBigQueryNetCost({ rows: [{ f: [{ v: "18.5" }] }] })).toBe(18.5);
  });

  it("pairs quota usage with its limit and notices an exceeded series", () => {
    const usage = series("generativelanguage.googleapis.com/generate_content_requests", "80");
    const limit = series("generativelanguage.googleapis.com/generate_content_requests", "100");
    expect(parseQuotaHeadroom(usage, limit)).toEqual({ remaining: 20, limit: 100 });
    expect(quotaExceeded(series("generativelanguage.googleapis.com/generate_content_requests", "1"))).toBe(true);
  });
});

describe("decideGoogleTile", () => {
  const base = {
    creditsRemaining: null,
    creditsOriginal: null,
    spendUsd: null,
    budgetUsd: null,
    quotaRemaining: null,
    quotaLimit: null,
    billingFailure: false,
    quotaBlocked: false,
    warnUsd: 10
  };

  it("prefers remaining Cloud Billing credits", () => {
    const tile = decideGoogleTile({ ...base, creditsRemaining: 25, creditsOriginal: 100 });
    expect(tile).toMatchObject({
      provider: "google",
      monitorTile: true,
      balance: 25,
      gaugeMax: 100,
      alertLevel: "ok",
      knownLimit: "credits"
    });
  });

  it("uses budget minus spend when there is no credit balance", () => {
    const tile = decideGoogleTile({ ...base, spendUsd: 32, budgetUsd: 40 });
    expect(tile).toMatchObject({
      balance: 8,
      gaugeMax: 40,
      alertLevel: "low",
      knownLimit: "budget"
    });
  });

  it("stays hidden until a number or a block exists", () => {
    expect(decideGoogleTile(base)).toBeNull();
  });

  it("turns a recent quota or billing failure into a critical tile", () => {
    const tile = decideGoogleTile({ ...base, quotaBlocked: true, spendUsd: 4, budgetUsd: 40 });
    expect(tile).toMatchObject({ alertLevel: "critical", status: "blocked", balance: 36 });
  });
});

function series(metric: string, value: string) {
  return {
    timeSeries: [
      {
        metric: { labels: { quota_metric: metric } },
        points: [{ value: { int64Value: value } }]
      }
    ]
  };
}
