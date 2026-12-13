import { describe, expect, it } from "vitest";
import { quoteStandardVideo } from "../standardVideoQuote.js";

const AFTER_HEYGEN_PROMO = new Date("2026-12-13T00:00:00.000Z");

describe("quoteStandardVideo", () => {
  it("prices a 30s HeyGen video from the active profile and ledger rates", () => {
    const quote = quoteStandardVideo({
      renderProfileId: "heygen-video",
      budgetMode: false,
      musicModel: "lyria-3-clip-preview",
      now: AFTER_HEYGEN_PROMO
    });

    expect(quote.videoProvider).toBe("heygen");
    expect(quote.sceneCount).toBe(4);
    expect(quote.billedVideoSeconds).toBe(24);
    expect(quote.videoSeconds).toBe(30);

    const video = quote.lines.find((line) => line.activity === "video");
    const images = quote.lines.find((line) => line.activity === "image");
    const script = quote.lines.find((line) => line.activity === "script");
    const tts = quote.lines.find((line) => line.activity === "tts");
    const music = quote.lines.find((line) => line.activity === "music");

    expect(video).toMatchObject({ provider: "heygen", operations: 24, usd: 0.48 });
    expect(images).toMatchObject({ provider: "gemini", operations: 4, operationUnit: "images" });
    expect(images?.usd).toBeCloseTo(0.268, 3);
    expect(script).toMatchObject({ provider: "gemini", operations: 2, operationUnit: "text_calls" });
    expect(tts).toMatchObject({ provider: "gemini", operations: 4, usd: 0.06 });
    expect(music).toMatchObject({ provider: "gemini", operations: 1, usd: 0.04 });
    expect(quote.usdByProvider.heygen).toBe(0.48);
    expect(quote.totalUsd).toBeCloseTo(0.85, 2);
  });

  it("moves the video line to fal when the active profile is Hailuo", () => {
    const quote = quoteStandardVideo({
      renderProfileId: "hailuo-i2v",
      budgetMode: false,
      musicModel: "lyria-3-clip-preview",
      now: AFTER_HEYGEN_PROMO
    });
    const video = quote.lines.find((line) => line.activity === "video");
    expect(quote.videoProvider).toBe("fal");
    expect(video?.provider).toBe("fal");
    expect(video?.usd).toBeCloseTo(quote.billedVideoSeconds * 0.045, 4);
    expect(quote.usdByProvider.heygen).toBeUndefined();
  });

  it("drops the music line in budget mode", () => {
    const quote = quoteStandardVideo({
      renderProfileId: "heygen-video",
      budgetMode: true,
      musicModel: "lyria-3-clip-preview",
      now: AFTER_HEYGEN_PROMO
    });
    expect(quote.lines.some((line) => line.activity === "music")).toBe(false);
  });
});
