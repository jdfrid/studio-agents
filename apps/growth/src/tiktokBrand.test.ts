import { describe, expect, it } from "vitest";
import { brandLayers, businessNoun, hookFor, wrapText } from "./tiktokBrand.js";
import { pickCarouselShort, TIKTOK_PRODUCT_TAGS, zernioPhotoBody, type ReadyShort } from "./zernio.js";

describe("tiktok branding", () => {
  it("names the business from the title", () => {
    expect(businessNoun("Salon video ad made in 60 seconds")).toBe("salon");
    expect(businessNoun("Real estate ad: one sentence to a full video")).toBe("apartment");
    expect(businessNoun("Online shop ad: one sentence")).toBe("online shop");
    expect(businessNoun("Something else")).toBe("business");
  });

  it("picks the same hook for the same job and rotates across jobs", () => {
    const title = "Restaurant ad: one sentence to a full video";
    expect(hookFor(title, "job-1")).toBe(hookFor(title, "job-1"));
    const hooks = new Set(Array.from({ length: 40 }, (_, index) => hookFor(title, `job-${index}`)));
    expect(hooks.size).toBeGreaterThanOrEqual(4);
    for (const hook of hooks) expect(hook).toMatch(/1 sentence/);
  });

  it("wraps long lines", () => {
    expect(wrapText("I typed 1 sentence about my restaurant", 18)).toBe("I typed 1 sentence\nabout my\nrestaurant");
  });

  it("keeps text inside the TikTok safe zones and ends on reelmino.com", () => {
    const plan = brandLayers({ width: 720, height: 1280, duration: 23.4 }, { style: "product", hook: "This gym ad took 1 sentence" });
    const names = plan.layers.map((item) => item.name);
    expect(names).toEqual(["mark", "hook0", "hook1", "end1", "end2", "end30", "end31"]);
    expect(plan.layers.find((item) => item.name === "end2")?.text).toContain("reelmino.com");
    expect(plan.endBox).toContain("gte(t,21.40)");
    for (const item of plan.layers) {
      const y = Number(item.layer.y);
      expect(y).toBeGreaterThan(1280 * 0.12);
      expect(y).toBeLessThan(1280 * 0.72);
      expect(item.layer.size).toBeGreaterThanOrEqual(28);
    }
  });

  it("gives Kitchen Tips only the small mark", () => {
    const plan = brandLayers({ width: 720, height: 1280, duration: 20 }, { style: "watermark" });
    expect(plan.layers.map((item) => item.name)).toEqual(["mark"]);
    expect(plan.endBox).toBeNull();
  });
});

function short(jobId: string, kind: "kitchen" | "product", hoursAgo: number, now: Date): ReadyShort {
  return { jobId, kind, slotIndex: 0, publishAt: new Date(now.getTime() - hoursAgo * 3_600_000), title: jobId, hashtags: [], channelUrl: "", mediaPath: `${jobId}.mp4`, mediaUrl: null };
}

describe("tiktok carousel", () => {
  const now = new Date("2026-12-10T13:00:00Z");

  it("uses a recent product Short that has not been a carousel", () => {
    const shorts = [short("k1", "kitchen", 1, now), short("p1", "product", 30, now), short("p2", "product", 5, now), short("p3", "product", 100, now)];
    expect(pickCarouselShort({ now, shorts, done: new Set(), videoPosted: new Set() })?.jobId).toBe("p2");
    expect(pickCarouselShort({ now, shorts, done: new Set(["p2"]), videoPosted: new Set() })?.jobId).toBe("p1");
    expect(pickCarouselShort({ now, shorts, done: new Set(["p1", "p2"]), videoPosted: new Set() })).toBeNull();
  });

  it("prefers a Short that did not already go out as a TikTok video", () => {
    const shorts = [short("p1", "product", 30, now), short("p2", "product", 5, now)];
    expect(pickCarouselShort({ now, shorts, done: new Set(), videoPosted: new Set(["p2"]) })?.jobId).toBe("p1");
  });

  it("builds a photo post body with the caption and tags", () => {
    const body = zernioPhotoBody({ title: "1 sentence → this gym ad #x", description: "Make yours free: reelmino.com", photoUrls: ["https://a/1.jpg", "https://a/2.jpg"], accountId: "acc" });
    expect(body.content).toBe("1 sentence → this gym ad x");
    expect(body.mediaItems).toEqual([{ type: "image", url: "https://a/1.jpg" }, { type: "image", url: "https://a/2.jpg" }]);
    expect((body.tiktokSettings as Record<string, unknown>).media_type).toBe("photo");
    expect(TIKTOK_PRODUCT_TAGS).toEqual(["smallbusiness", "marketingtips", "aivideo"]);
  });
});
