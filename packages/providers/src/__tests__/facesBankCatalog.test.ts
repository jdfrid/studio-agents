import { describe, expect, it } from "vitest";
import { parseFacesBankManifest, selectFacesFromBank } from "@studio/shared";
import { availableFaces, loadFacesBank } from "../facesBankStore.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("ingested faces bank catalog", () => {
  it("loads the AI portraits plus the first two FaceStudio batches", () => {
    const bank = loadFacesBank();
    const parsed = parseFacesBankManifest(JSON.parse(readFileSync(join(bank.dir, "manifest.json"), "utf8")));
    expect(parsed.faces).toHaveLength(469);
    expect(availableFaces(bank)).toHaveLength(469);
    expect(bank.faces.every((face) => face.available)).toBe(true);
    expect(parsed.faces.filter((face) => face.source === "ai-generated")).toHaveLength(49);
    expect(parsed.faces.filter((face) => face.source === "facestudio")).toHaveLength(420);
  });

  it("spot-checks child, Jewish, Haredi, Muslim, and quirky briefs", () => {
    const catalog = availableFaces();

    const child = selectFacesFromBank({
      catalog,
      title: "Kids lunchbox",
      sourceText: "A playful ad for a children's lunchbox. Show a happy kid at school.",
      seed: "child"
    });
    expect(child.faces[0]?.ageGroup).toBe("child");

    const jewish = selectFacesFromBank({
      catalog,
      title: "קהילה יהודית",
      sourceText: "סרטון על משפחה יהודית וחג בבית הכנסת",
      seed: "jewish"
    });
    expect(["jewish", "jewish_orthodox", "jewish_haredi"]).toContain(jewish.faces[0]?.religion);
    expect(jewish.attributes.ethnicity).not.toBe("south_asian");

    const haredi = selectFacesFromBank({
      catalog,
      title: "קהילה חרדית",
      sourceText: "סרטון על חיי משפחה חרדית",
      creative: { characterType: "חרדי" },
      seed: "haredi"
    });
    expect(haredi.faces[0]?.religion).toBe("jewish_haredi");

    const muslim = selectFacesFromBank({
      catalog,
      title: "Ramadan iftar",
      sourceText: "A Muslim family gathering for iftar at the mosque",
      seed: "muslim"
    });
    expect(muslim.faces[0]?.religion).toBe("muslim");

    const quirky = selectFacesFromBank({
      catalog,
      title: "Funny gadget",
      sourceText: "Quirky humorous presenter with a weird funny face tries a silly gadget",
      seed: "quirky"
    });
    expect(quirky.faces[0]?.style).toBe("quirky");
  });
});
