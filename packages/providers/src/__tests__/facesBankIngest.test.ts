import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseFacesBankManifest } from "@studio/shared";
import { availableFaces, loadFacesBank } from "../facesBankStore.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwABhQIAX6vV0gAAAABJRU5ErkJggg==",
  "base64"
);

describe("faces bank ingest", () => {
  it("writes only rows the runtime manifest schema accepts, including source", () => {
    const from = mkdtempSync(join(tmpdir(), "faces-ingest-from-"));
    const bank = mkdtempSync(join(tmpdir(), "faces-ingest-bank-"));
    mkdirSync(join(from, "images"));
    writeFileSync(join(from, "images", "ok.png"), TINY_PNG);
    writeFileSync(join(from, "images", "bad.png"), TINY_PNG);
    writeFileSync(
      join(from, "faces.json"),
      JSON.stringify([
        {
          id: "ok-face-01",
          file: "images/ok.png",
          mimeType: "image/png",
          ageGroup: "adult",
          gender: "female",
          ethnicity: "white",
          religion: "none",
          style: "everyday",
          tags: ["demo"],
          labelHe: "תקינה",
          labelEn: "Valid",
          enabled: true,
          source: "ai-generated",
          extraIgnored: "drop-me"
        },
        {
          id: "a",
          file: "images/bad.png",
          mimeType: "image/png",
          ageGroup: "adult",
          gender: "male",
          ethnicity: "black",
          labelHe: "קצר",
          labelEn: "Too short",
          enabled: true
        }
      ])
    );

    const result = spawnSync(
      process.execPath,
      [
        resolve("scripts/ingest-faces-bank.mjs"),
        "--from",
        from,
        "--meta",
        join(from, "faces.json"),
        "--bank",
        bank,
        "--allow-small"
      ],
      { cwd: resolve("."), encoding: "utf8" }
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/ingested ok-face-01/);
    expect(result.stdout + result.stderr).toMatch(/skip a/);

    const raw = JSON.parse(readFileSync(join(bank, "manifest.json"), "utf8"));
    const manifest = parseFacesBankManifest(raw);
    expect(manifest.faces).toHaveLength(1);
    expect(manifest.faces[0]?.id).toBe("ok-face-01");
    expect(manifest.faces[0]?.source).toBe("ai-generated");
    expect(manifest.faces[0]).not.toHaveProperty("extraIgnored");

    const loaded = loadFacesBank(bank);
    expect(availableFaces(loaded).map((face) => face.id)).toEqual(["ok-face-01"]);
  });
});
