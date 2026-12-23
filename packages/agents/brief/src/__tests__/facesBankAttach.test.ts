import { describe, expect, it } from "vitest";
import { planFacesBankForBrief, saveFacesBankAnchors } from "../facesBankAttach.js";
import type { FaceRecord } from "@studio/shared";

const catalog: FaceRecord[] = [
  {
    id: "elderly-woman-white-01",
    file: "images/elderly-woman-white-01.jpg",
    mimeType: "image/jpeg",
    ageGroup: "elderly",
    gender: "female",
    ethnicity: "white",
    religion: "none",
    style: "everyday",
    tags: ["grandmother"],
    labelHe: "סבתא",
    labelEn: "Grandmother",
    enabled: true
  },
  {
    id: "child-boy-black-01",
    file: "images/child-boy-black-01.jpg",
    mimeType: "image/jpeg",
    ageGroup: "child",
    gender: "male",
    ethnicity: "black",
    religion: "none",
    style: "everyday",
    tags: ["child"],
    labelHe: "ילד",
    labelEn: "Boy",
    enabled: true
  }
];

describe("faces bank pipeline attach", () => {
  it("plans a bank face when the brief needs a person and no cast photo was uploaded", () => {
    const plan = planFacesBankForBrief({
      catalog,
      brief: {
        title: "מתנה לסבתא",
        sourceText: "סבתא אופה עוגה לנכדים",
        attachments: []
      }
    });
    expect(plan.selection.faces[0]?.id).toBe("elderly-woman-white-01");
    expect(plan.instruction).toMatch(/FACES BANK/);
  });

  it("does not plan a bank face when the user uploaded a character photo", () => {
    const plan = planFacesBankForBrief({
      catalog,
      brief: {
        title: "Founder",
        sourceText: "Our founder talks about the product",
        attachments: [
          {
            name: "me.jpg",
            mimeType: "image/jpeg",
            kind: "image",
            role: "anchor",
            dataUrl: "data:image/jpeg;base64,AAAA"
          }
        ]
      }
    });
    expect(plan.selection.reason).toBe("user_cast_photos");
    expect(plan.selection.faces).toEqual([]);
  });

  it("saves selected faces as faces_bank visual anchors", async () => {
    const saved: string[] = [];
    const anchors = await saveFacesBankAnchors({
      faces: [catalog[0]!],
      loadImage: () => ({ body: Buffer.from("face"), mimeType: "image/jpeg", absolutePath: "/tmp/face.jpg" }),
      save: async (face) => {
        saved.push(face.id);
        return { gcsPath: `runs/x/${face.id}.jpg`, mimeType: "image/jpeg" };
      }
    });
    expect(saved).toEqual(["elderly-woman-white-01"]);
    expect(anchors).toEqual([
      {
        name: "elderly-woman-white-01.jpg",
        gcsPath: "runs/x/elderly-woman-white-01.jpg",
        mimeType: "image/jpeg",
        role: "faces_bank"
      }
    ]);
  });
});
