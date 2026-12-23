import { describe, expect, it } from "vitest";
import {
  END_CARD_RESERVE_SECONDS,
  estimateRunCost,
  storySecondsForBrief,
  geminiVeoMode,
  isCorporateProductFilm,
  isProductAdBrief,
  planSceneLayout,
  visualPlateCount,
  applyVisualPlateSceneCount,
  veoGenerateAudio,
  veoModelTier,
  veoSupportsNativeAudio
} from "../budget.js";

describe("planSceneLayout", () => {
  it("aligns 30s budget brief with 4s Veo bucket (popcorn ad fix)", () => {
    const layout = planSceneLayout(30, true, { forcedVeoBucket: "4", renderProfileId: "omni-multiclip" });
    expect(layout.sceneCount).toBe(8);
    expect(layout.clipSeconds).toBe(4);
    expect(layout.totalVideoSeconds).toBe(32);
    expect(layout.veoMode).toBe("multiclip");
    // Old bug: TARGET_SCENE_SECONDS=10 → 3 scenes × 4s = 12s total
    expect(layout.totalVideoSeconds).not.toBe(12);
  });

  it("plans at least 30s (ceil to 4×8s) in extend mode for a 30s brief", () => {
    const layout = planSceneLayout(30, true, { veoMode: "extend", renderProfileId: "veo-extend" });
    expect(layout.veoMode).toBe("extend");
    expect(layout.sceneCount).toBe(4);
    expect(layout.clipSeconds).toBe(8);
    expect(layout.totalVideoSeconds).toBe(32);
  });

  it("uses ceil beats for kling-i2v so 30s brief is not undershot", () => {
    const layout = planSceneLayout(30, true, { renderProfileId: "kling-i2v" });
    expect(layout.sceneCount).toBe(3);
    expect(layout.clipSeconds).toBe(10);
    expect(layout.totalVideoSeconds).toBe(30);
  });

  it("plans HeyGen Video at 6s beats so a 30s brief is 5 clips", () => {
    const layout = planSceneLayout(30, true, { renderProfileId: "heygen-video" });
    expect(layout.sceneCount).toBe(5);
    expect(layout.clipSeconds).toBe(6);
    expect(layout.totalVideoSeconds).toBe(30);
  });

  it("ceils wan-i2v so 25s brief becomes 6×5s", () => {
    const layout = planSceneLayout(25, true, { renderProfileId: "wan-i2v" });
    expect(layout.sceneCount).toBe(5);
    expect(layout.totalVideoSeconds).toBe(25);
  });
});

describe("storySecondsForBrief", () => {
  it("leaves room for the end card so a 30s HeyGen brief is 4 beats + card (~30s, not ~39s)", () => {
    expect(storySecondsForBrief(30)).toBe(30 - END_CARD_RESERVE_SECONDS);
    const layout = planSceneLayout(storySecondsForBrief(30), true, { renderProfileId: "heygen-video" });
    expect(layout.sceneCount).toBe(4);
    expect(layout.totalVideoSeconds).toBe(24);
  });

  it("keeps short briefs whole", () => {
    expect(storySecondsForBrief(15)).toBe(15);
  });
});

describe("isProductAdBrief", () => {
  it("detects Hebrew product-ad briefs", () => {
    expect(isProductAdBrief({ title: "פרסומת פופקומן", sourceText: "ילדים בגן" })).toBe(true);
    expect(isProductAdBrief({ title: "Documentary", sourceText: "nature film" })).toBe(false);
  });

  it("detects corporate_product film template", () => {
    expect(isCorporateProductFilm({ creative: { filmTemplate: "corporate_product" } })).toBe(true);
    expect(isProductAdBrief({ title: "x", sourceText: "y", creative: { filmTemplate: "corporate_product" } })).toBe(
      true
    );
  });
});

describe("estimateRunCost", () => {
  it("flags Standard Veo as expensive (~50 NIS for 30s normal)", () => {
    const est = estimateRunCost(
      { budgetMode: false, durationSeconds: 30 },
      { videoModel: "veo-3.1-generate-preview", veoGenerateAudio: true, usdToIls: 3.6 }
    );
    expect(est.veoTier).toBe("standard");
    expect(est.isExpensive).toBe(true);
    expect(est.nis).toBeGreaterThan(40);
    expect(est.warning).toContain("Standard");
  });

  it("estimates budget lite run with bucket-aligned scene count", () => {
    const est = estimateRunCost(
      { budgetMode: true, durationSeconds: 30 },
      {
        videoModel: "veo-3.1-lite-generate-preview",
        veoGenerateAudio: false,
        usdToIls: 3.6,
        forcedVeoBucket: "4"
      }
    );
    expect(est.sceneCount).toBe(8);
    expect(est.veoSeconds).toBe(32);
    expect(est.isExpensive).toBe(false);
  });

  it("estimates extend mode with 4 Veo calls for 30s brief", () => {
    const est = estimateRunCost(
      { budgetMode: true, durationSeconds: 30 },
      {
        videoModel: "veo-3.1-fast-generate-preview",
        veoGenerateAudio: false,
        usdToIls: 3.6,
        renderProfileId: "veo-extend"
      }
    );
    expect(est.sceneCount).toBe(4);
    expect(est.veoSeconds).toBe(32);
  });

  it("uses actual script scenes when provided", () => {
    const est = estimateRunCost(
      { budgetMode: true, durationSeconds: 30, scenes: [{ durationBucket: "4" }, { durationBucket: "4" }, { durationBucket: "4" }] },
      { videoModel: "veo-3.1-fast-generate-preview", veoGenerateAudio: false, usdToIls: 3.6 }
    );
    expect(est.sceneCount).toBe(3);
    expect(est.veoSeconds).toBe(12);
  });

  it("estimates Hailuo 30s well below Omni ₪13", () => {
    const hailuo = estimateRunCost(
      { budgetMode: true, durationSeconds: 30 },
      { usdToIls: 3.6, renderProfileId: "hailuo-i2v" }
    );
    const omni = estimateRunCost(
      { budgetMode: true, durationSeconds: 30 },
      { usdToIls: 3.6, renderProfileId: "omni-multiclip" }
    );
    expect(hailuo.renderProfileId).toBe("hailuo-i2v");
    expect(hailuo.perSecondUsd).toBe(0.045);
    expect(hailuo.nis).toBeLessThan(8);
    expect(omni.perSecondUsd).toBe(0.1);
    expect(omni.nis).toBeGreaterThan(hailuo.nis);
  });

  it("estimates Wan photo runs near fal 720p list price", () => {
    const est = estimateRunCost(
      { budgetMode: true, durationSeconds: 30 },
      { usdToIls: 3.6, renderProfileId: "wan-i2v" }
    );
    expect(est.renderProfileId).toBe("wan-i2v");
    expect(est.perSecondUsd).toBe(0.1);
    expect(est.veoUsd).toBeCloseTo(est.veoSeconds * 0.1, 5);
  });

  it("estimates Kling Avatar lip-sync cheaper than Wan", () => {
    const wan = estimateRunCost(
      { budgetMode: true, durationSeconds: 30 },
      { usdToIls: 3.6, renderProfileId: "wan-i2v" }
    );
    const avatar = estimateRunCost(
      { budgetMode: true, durationSeconds: 30 },
      { usdToIls: 3.6, renderProfileId: "kling-avatar-i2v" }
    );
    expect(avatar.perSecondUsd).toBeLessThan(wan.perSecondUsd);
    expect(avatar.videoProviderLabel).toMatch(/Avatar/i);
  });
});
describe("veoModelTier", () => {
  it("detects tiers", () => {
    expect(veoModelTier("veo-3.1-lite-generate-preview")).toBe("lite");
    expect(veoModelTier("veo-3.1-fast-generate-preview")).toBe("fast");
    expect(veoModelTier("veo-3.1-generate-preview")).toBe("standard");
  });
});

describe("veoSupportsNativeAudio", () => {
  it("only standard models accept generateAudio API param", () => {
    expect(veoSupportsNativeAudio("veo-3.1-generate-preview")).toBe(true);
    expect(veoSupportsNativeAudio("veo-3.1-fast-generate-preview")).toBe(false);
    expect(veoSupportsNativeAudio("veo-3.1-lite-generate-preview")).toBe(false);
  });
});

describe("veoGenerateAudio", () => {
  it("defaults to off unless GEMINI_VEO_AUDIO=1", () => {
    const prev = process.env.GEMINI_VEO_AUDIO;
    delete process.env.GEMINI_VEO_AUDIO;
    expect(veoGenerateAudio()).toBe(false);
    process.env.GEMINI_VEO_AUDIO = "1";
    expect(veoGenerateAudio()).toBe(true);
    if (prev === undefined) delete process.env.GEMINI_VEO_AUDIO;
    else process.env.GEMINI_VEO_AUDIO = prev;
  });
});

describe("visualPlateCount", () => {
  it("treats product stills as a pool the engine should place", () => {
    expect(visualPlateCount([{ role: "product" }, { role: "product" }])).toBe(2);
  });

  it("treats 3+ unassigned uploads as location plates, not a single cast lock", () => {
    expect(visualPlateCount([{ role: "anchor" }, { role: "anchor" }])).toBe(0);
    expect(visualPlateCount(Array.from({ length: 8 }, () => ({ role: "anchor" })))).toBe(8);
  });
  it("treats scene stills as plates", () => {
    expect(visualPlateCount([{ role: "scene" }, { role: "scene" }, { role: "scene" }])).toBe(3);
  });
  it("does not treat faces-bank portraits as a location plate pool", () => {
    expect(visualPlateCount([{ role: "faces_bank" }, { role: "faces_bank" }])).toBe(0);
  });
});

describe("applyVisualPlateSceneCount", () => {
  it("keeps the duration-planned beat count when extra stills are uploaded", () => {
    const layout = planSceneLayout(30, true, { renderProfileId: "wan-i2v" });
    const next = applyVisualPlateSceneCount(layout, 8, { beatI2v: true, extend: false });
    expect(next.sceneCount).toBe(layout.sceneCount);
    expect(next.totalVideoSeconds).toBe(layout.totalVideoSeconds);
    expect(next.totalVideoSeconds).toBe(30);
  });

  it("does not grow extend chains or shrink existing plans", () => {
    const layout = planSceneLayout(30, true, { renderProfileId: "wan-i2v" });
    expect(applyVisualPlateSceneCount(layout, 2, { beatI2v: true, extend: false }).sceneCount).toBe(layout.sceneCount);
    const extend = planSceneLayout(30, true, { veoMode: "extend", renderProfileId: "veo-extend" });
    expect(applyVisualPlateSceneCount(extend, 8, { beatI2v: true, extend: true }).sceneCount).toBe(extend.sceneCount);
  });
});

describe("geminiVeoMode", () => {
  it("defaults to multiclip unless GEMINI_VEO_MODE=extend", () => {
    const prev = process.env.GEMINI_VEO_MODE;
    delete process.env.GEMINI_VEO_MODE;
    expect(geminiVeoMode()).toBe("multiclip");
    process.env.GEMINI_VEO_MODE = "extend";
    expect(geminiVeoMode()).toBe("extend");
    if (prev === undefined) delete process.env.GEMINI_VEO_MODE;
    else process.env.GEMINI_VEO_MODE = prev;
  });
});
