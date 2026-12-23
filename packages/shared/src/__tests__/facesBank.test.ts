import { describe, expect, it } from "vitest";
import {
  contentNeedsPerson,
  facesBankCastInstruction,
  inferFaceAttributes,
  isCastVisualAnchor,
  selectFacesFromBank,
  type FaceRecord
} from "../facesBank.js";

const catalog: FaceRecord[] = [
  face({
    id: "child-girl-white-01",
    ageGroup: "child",
    gender: "female",
    ethnicity: "white",
    tags: ["child", "girl"]
  }),
  face({
    id: "young-man-black-01",
    ageGroup: "young_adult",
    gender: "male",
    ethnicity: "black",
    style: "everyday",
    tags: ["young"]
  }),
  face({
    id: "adult-woman-white-pro-01",
    ageGroup: "adult",
    gender: "female",
    ethnicity: "white",
    style: "professional",
    tags: ["professional"]
  }),
  face({
    id: "elderly-woman-white-01",
    ageGroup: "elderly",
    gender: "female",
    ethnicity: "white",
    tags: ["grandmother", "elderly"]
  }),
  face({
    id: "elderly-man-black-01",
    ageGroup: "elderly",
    gender: "male",
    ethnicity: "black",
    tags: ["grandfather"]
  }),
  face({
    id: "haredi-man-01",
    ageGroup: "adult",
    gender: "male",
    ethnicity: "white",
    religion: "jewish_haredi",
    style: "religious",
    tags: ["haredi", "jewish"]
  }),
  face({
    id: "muslim-woman-01",
    ageGroup: "adult",
    gender: "female",
    ethnicity: "middle_eastern",
    religion: "muslim",
    style: "religious",
    tags: ["hijab", "muslim"]
  }),
  face({
    id: "quirky-man-01",
    ageGroup: "adult",
    gender: "male",
    ethnicity: "mixed",
    style: "quirky",
    tags: ["quirky", "funny"]
  }),
  face({
    id: "adult-man-white-01",
    ageGroup: "adult",
    gender: "male",
    ethnicity: "white",
    tags: ["everyday"]
  })
];

describe("faces bank selection", () => {
  it("picks an elderly woman for grandmother content", () => {
    const selected = selectFacesFromBank({
      catalog,
      title: "מתנה לסבתא",
      sourceText: "סרטון חם על סבתא שמכינה עוגה לנכדים",
      seed: "grandma"
    });
    expect(selected.reason).toBe("content_match");
    expect(selected.faces[0]?.id).toBe("elderly-woman-white-01");
  });

  it("picks a child for a kids product", () => {
    const selected = selectFacesFromBank({
      catalog,
      title: "Kids lunchbox",
      sourceText: "A playful ad for a children's lunchbox. Show a happy kid at school.",
      seed: "kid"
    });
    expect(selected.faces[0]?.ageGroup).toBe("child");
  });

  it("matches Haredi and Muslim religious topics", () => {
    const haredi = selectFacesFromBank({
      catalog,
      title: "קהילה חרדית",
      sourceText: "סרטון על חיי משפחה חרדית בירושלים",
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
  });

  it("matches quirky humorous content", () => {
    const selected = selectFacesFromBank({
      catalog,
      title: "Funny gadget",
      sourceText: "Quirky humorous presenter with a weird funny face tries a silly gadget",
      seed: "quirky"
    });
    expect(selected.faces[0]?.style).toBe("quirky");
  });

  it("honors an explicit face id over content", () => {
    const selected = selectFacesFromBank({
      catalog,
      title: "Grandma story",
      sourceText: "A grandmother baking",
      creative: { faceId: "young-man-black-01" },
      seed: "explicit"
    });
    expect(selected.reason).toBe("explicit_id");
    expect(selected.faces.map((item) => item.id)).toEqual(["young-man-black-01"]);
  });

  it("uses creative age and gender when set", () => {
    const selected = selectFacesFromBank({
      catalog,
      title: "Clinic",
      sourceText: "A doctor explains the treatment",
      creative: { ageGroup: "מבוגר", voiceGender: "female", characterType: "רופא" },
      seed: "doctor"
    });
    expect(selected.reason).toBe("explicit_attributes");
    expect(selected.faces[0]?.gender).toBe("female");
    expect(selected.faces[0]?.ageGroup).toBe("adult");
  });

  it("selects two faces for a couple or dialogue", () => {
    const selected = selectFacesFromBank({
      catalog,
      title: "זוגיות",
      sourceText: "שיחה בין זוג על חופשה משותפת",
      creative: { characterType: "זוג" },
      seed: "couple"
    });
    expect(selected.faces).toHaveLength(2);
    expect(new Set(selected.faces.map((item) => item.gender)).size).toBe(2);
  });

  it("does not force a face for product-only content", () => {
    const selected = selectFacesFromBank({
      catalog,
      title: "Gold watch",
      sourceText: "Product only packshot of a gold watch on marble. No people.",
      creative: { characterType: "ללא דמות" },
      seed: "product"
    });
    expect(selected.faces).toEqual([]);
    expect(selected.reason).toBe("no_person_needed");
  });

  it("lets user cast photos win over the bank", () => {
    const selected = selectFacesFromBank({
      catalog,
      title: "Founder story",
      sourceText: "Our founder talks to camera",
      hasUserCastPhotos: true,
      creative: { faceId: "adult-woman-white-pro-01" }
    });
    expect(selected.reason).toBe("user_cast_photos");
    expect(selected.faces).toEqual([]);
  });

  it("skips when face mode is off", () => {
    const selected = selectFacesFromBank({
      catalog,
      title: "Grandma",
      sourceText: "סבתא בגינה",
      creative: { faceMode: "off" }
    });
    expect(selected.reason).toBe("mode_off");
  });

  it("falls back cleanly when the bank is empty", () => {
    const selected = selectFacesFromBank({
      catalog: [],
      title: "Grandma",
      sourceText: "A grandmother tells a story"
    });
    expect(selected.reason).toBe("bank_empty");
    expect(selected.faces).toEqual([]);
  });

  it("skips product plates unless a face id is explicit", () => {
    const skipped = selectFacesFromBank({
      catalog,
      title: "Hotel tour",
      sourceText: "Show the lobby and rooms",
      hasProductOrLocationPlates: true
    });
    expect(skipped.reason).toBe("product_or_location_plates");

    const forced = selectFacesFromBank({
      catalog,
      title: "Hotel tour",
      sourceText: "Show the lobby and rooms",
      hasProductOrLocationPlates: true,
      creative: { faceId: "adult-man-white-01" }
    });
    expect(forced.faces[0]?.id).toBe("adult-man-white-01");
  });
});

describe("faces bank helpers", () => {
  it("treats faces_bank anchors as cast photos", () => {
    expect(isCastVisualAnchor({ role: "faces_bank" })).toBe(true);
    expect(isCastVisualAnchor({ role: "anchor" })).toBe(true);
    expect(isCastVisualAnchor({ role: "product" })).toBe(false);
  });

  it("detects person-needed vs product-only copy", () => {
    expect(contentNeedsPerson({ catalog, sourceText: "סבתא מבשלת" })).toBe(true);
    expect(contentNeedsPerson({ catalog, sourceText: "Product only packshot, no people" })).toBe(false);
  });

  it("infers elderly female attributes from Hebrew copy", () => {
    const attrs = inferFaceAttributes({ catalog, sourceText: "סבתא בגינה עם הנכדים" });
    expect(attrs.ageGroup).toBe("elderly");
    expect(attrs.gender).toBe("female");
  });

  it("does not treat Hebrew יהודי as south_asian הודי", () => {
    for (const sourceText of ["יהודי", "אישה יהודיה", "משפחה יהודית", "קהילה של יהודים"]) {
      const attrs = inferFaceAttributes({ catalog, sourceText });
      expect(attrs.religion).toBe("jewish");
      expect(attrs.ethnicity).not.toBe("south_asian");
    }
    const indian = inferFaceAttributes({ catalog, sourceText: "איש הודי עם טורבן" });
    expect(indian.ethnicity).toBe("south_asian");
  });

  it("matches a Hebrew Jewish brief to a Jewish, Orthodox, or Haredi face", () => {
    const selected = selectFacesFromBank({
      catalog,
      title: "קהילה יהודית",
      sourceText: "סרטון על משפחה יהודית בירושלים",
      seed: "jewish-he"
    });
    expect(["jewish", "jewish_orthodox", "jewish_haredi"]).toContain(selected.faces[0]?.religion);
    expect(selected.attributes.ethnicity).not.toBe("south_asian");
  });

  it("describes selected faces for downstream prompts", () => {
    const text = facesBankCastInstruction([catalog[3]!]);
    expect(text).toMatch(/FACES BANK/);
    expect(text).toMatch(/elderly/);
  });
});

function face(partial: Partial<FaceRecord> & Pick<FaceRecord, "id" | "ageGroup" | "gender" | "ethnicity">): FaceRecord {
  return {
    file: `images/${partial.id}.jpg`,
    mimeType: "image/jpeg",
    religion: "none",
    style: "everyday",
    tags: [],
    labelHe: partial.id,
    labelEn: partial.id,
    enabled: true,
    ...partial
  };
}
