import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { availableFaces, loadFacesBank, readFaceImage } from "../facesBankStore.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwABhQIAX6vV0gAAAABJRU5ErkJggg==",
  "base64"
);

describe("faces bank store", () => {
  it("loads only faces whose image files exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "faces-bank-"));
    mkdirSync(join(dir, "images"));
    writeFileSync(join(dir, "images", "ready.png"), TINY_PNG);
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        version: 1,
        source: "facestudio",
        faces: [
          {
            id: "ready-face",
            file: "images/ready.png",
            mimeType: "image/png",
            ageGroup: "adult",
            gender: "female",
            ethnicity: "white",
            religion: "none",
            style: "everyday",
            tags: ["test"],
            labelHe: "מוכנה",
            labelEn: "Ready",
            enabled: true
          },
          {
            id: "missing-face",
            file: "images/missing.png",
            mimeType: "image/png",
            ageGroup: "adult",
            gender: "male",
            ethnicity: "black",
            labelHe: "חסר",
            labelEn: "Missing",
            enabled: true
          }
        ]
      })
    );

    const bank = loadFacesBank(dir);
    expect(bank.faces).toHaveLength(2);
    expect(availableFaces(bank).map((face) => face.id)).toEqual(["ready-face"]);
    const image = readFaceImage(bank.faces[0]!, dir);
    expect(image?.mimeType).toBe("image/png");
    expect(image?.body.length).toBeGreaterThan(10);
  });

  it("returns an empty bank when the manifest is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "faces-bank-empty-"));
    const bank = loadFacesBank(dir);
    expect(bank.faces).toEqual([]);
    expect(availableFaces(bank)).toEqual([]);
  });
});
