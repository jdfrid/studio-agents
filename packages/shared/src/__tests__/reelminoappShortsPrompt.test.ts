import { describe, expect, it } from "vitest";
import { buildProductDemo, PRODUCT_BUSINESSES, PRODUCT_FEATURES } from "../shortsGrowth.js";
import {
  hashtagsFromDescription,
  isReelminoAppShortsPrompt,
  reelminoAppShortsLength,
  reelminoAppShortsPrompt,
  reelminoBusinessFacts,
  stripReelminoAppShortsPrompt,
  veoUserRequirements
} from "../prompts/reelminoappShortsPrompt.js";

describe("reelminoapp shorts prompt", () => {
  it("fills the business, feature, and a 20 second default", () => {
    const bakery = PRODUCT_BUSINESSES.find((item) => item.id === "bakery")!;
    const feature = PRODUCT_FEATURES[0]!;
    const demo = buildProductDemo(feature, bakery);
    const place = reelminoBusinessFacts({ label: demo.businessLabel, prompt: demo.prompt, result: demo.lines[0] });
    expect(place).toEqual({ businessName: "Tel Aviv bakery", businessType: "bakery", city: "Tel Aviv" });
    const prompt = reelminoAppShortsPrompt({
      ...place,
      feature: demo.featureName,
      title: demo.title,
      hashtags: hashtagsFromDescription(demo.description)
    });
    expect(isReelminoAppShortsPrompt(prompt)).toBe(true);
    expect(prompt).toContain("Business: Tel Aviv bakery (bakery, Tel Aviv)");
    expect(prompt).toContain(`Reelmino feature to demo: ${feature.name}`);
    expect(prompt).toContain("Length: 20 seconds, vertical 9:16");
    expect(prompt).toContain("Try it free at reelmino.com");
    expect(prompt).toContain("ScriptOutput JSON");
    expect(prompt).toContain("Avoid: fake UI text");
    expect(prompt).toContain(demo.title);
    expect(hashtagsFromDescription(demo.description)).toHaveLength(3);
    expect(reelminoAppShortsLength(undefined)).toBe(20);
    expect(reelminoAppShortsLength(0)).toBe(20);
    expect(reelminoAppShortsLength(15.2)).toBe(15);
  });

  it("uses local when the catalog names no city", () => {
    const restaurant = PRODUCT_BUSINESSES.find((item) => item.id === "restaurant")!;
    expect(reelminoBusinessFacts(restaurant)).toEqual({
      businessName: "family restaurant",
      businessType: "restaurant",
      city: "local"
    });
    const shop = PRODUCT_BUSINESSES.find((item) => item.id === "ecommerce")!;
    expect(reelminoBusinessFacts(shop).businessName).toBe("online shop");
  });

  it("strips the producer spec before it can be sent to the video model", () => {
    const prompt = reelminoAppShortsPrompt({
      businessName: "Tel Aviv bakery",
      businessType: "bakery",
      city: "Tel Aviv",
      feature: "automatic branding",
      lengthSeconds: 20
    });
    const instructions = `No trailers. Do not make a kitchen video.\n\n${prompt}\n\nLOCKED NARRATION (write exactly 1 scenes): [1] Watch this bakery.`;
    const requirements = veoUserRequirements(instructions);
    expect(requirements).toContain("No trailers");
    expect(requirements).toContain("Do not make a kitchen");
    expect(requirements).toContain("LOCKED NARRATION");
    expect(requirements).not.toContain("Act as a viral");
    expect(requirements).not.toContain("REELMINOAPP_SHORTS_PROMPT");
    expect(stripReelminoAppShortsPrompt("plain brief")).toBe("plain brief");
    expect(veoUserRequirements(undefined)).toBe("");
  });
});
