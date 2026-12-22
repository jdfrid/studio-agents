#!/usr/bin/env node
/**
 * Ingest FaceStudio portraits into assets/faces-bank.
 *
 *   node scripts/ingest-faces-bank.mjs --from ./export --meta ./export/faces.json
 *
 * --meta is a JSON array of face records. `file` is the source filename inside --from.
 * Existing manifest entries with the same id are replaced.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";

const args = parseArgs(process.argv.slice(2));
if (!args.from || !args.meta) {
  console.error("Usage: node scripts/ingest-faces-bank.mjs --from <dir> --meta <faces.json> [--bank <dir>] [--allow-small]");
  process.exit(1);
}

const bankDir = resolve(args.bank || join(process.cwd(), "assets", "faces-bank"));
const imagesDir = join(bankDir, "images");
const manifestPath = join(bankDir, "manifest.json");
mkdirSync(imagesDir, { recursive: true });

const incoming = JSON.parse(readFileSync(resolve(args.meta), "utf8"));
if (!Array.isArray(incoming)) {
  console.error("--meta must be a JSON array of face records");
  process.exit(1);
}

const manifest = existsSync(manifestPath)
  ? JSON.parse(readFileSync(manifestPath, "utf8"))
  : { version: 1, source: "facestudio", faces: [] };
const byId = new Map((manifest.faces ?? []).map((face) => [face.id, face]));

const AGE = new Set(["child", "young_adult", "adult", "elderly"]);
const GENDER = new Set(["male", "female"]);
const ETHNICITY = new Set(["black", "white", "east_asian", "south_asian", "middle_eastern", "hispanic", "mixed", "other"]);
const RELIGION = new Set(["none", "jewish", "jewish_orthodox", "jewish_haredi", "muslim", "christian", "christian_orthodox", "hindu", "buddhist", "other"]);
const STYLE = new Set(["everyday", "professional", "quirky", "religious", "traditional"]);
const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

let ingested = 0;
let skipped = 0;

for (const raw of incoming) {
  const id = String(raw.id ?? "").trim();
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
    console.warn(`skip: invalid id ${JSON.stringify(raw.id)}`);
    skipped += 1;
    continue;
  }
  const sourceName = String(raw.file ?? `${id}.jpg`);
  const sourcePath = resolve(args.from, sourceName);
  if (!existsSync(sourcePath)) {
    console.warn(`skip ${id}: missing file ${sourcePath}`);
    skipped += 1;
    continue;
  }
  const ext = extname(sourcePath).toLowerCase() || ".jpg";
  const mimeType = raw.mimeType || MIME[ext];
  if (!mimeType) {
    console.warn(`skip ${id}: unsupported extension ${ext}`);
    skipped += 1;
    continue;
  }
  const size = probeSize(readFileSync(sourcePath));
  const min = 512;
  if (!args.allowSmall && size && (size.width < min || size.height < min)) {
    console.warn(`skip ${id}: ${size.width}x${size.height} is below ${min}x${min}`);
    skipped += 1;
    continue;
  }
  if (!AGE.has(raw.ageGroup) || !GENDER.has(raw.gender) || !ETHNICITY.has(raw.ethnicity)) {
    console.warn(`skip ${id}: ageGroup/gender/ethnicity missing or invalid`);
    skipped += 1;
    continue;
  }

  const destName = `${id}${ext === ".jpeg" ? ".jpg" : ext}`;
  copyFileSync(sourcePath, join(imagesDir, destName));
  byId.set(id, {
    id,
    file: `images/${destName}`,
    mimeType,
    ageGroup: raw.ageGroup,
    gender: raw.gender,
    ethnicity: raw.ethnicity,
    religion: RELIGION.has(raw.religion) ? raw.religion : "none",
    style: STYLE.has(raw.style) ? raw.style : "everyday",
    tags: Array.isArray(raw.tags) ? raw.tags.map(String).slice(0, 40) : [],
    labelHe: String(raw.labelHe || raw.labelEn || id),
    labelEn: String(raw.labelEn || raw.labelHe || id),
    enabled: raw.enabled !== false,
    source: raw.source || "facestudio",
    ...(raw.notes ? { notes: String(raw.notes) } : {})
  });
  ingested += 1;
  console.log(`ingested ${id} -> images/${destName}${size ? ` (${size.width}x${size.height})` : ""}`);
}

manifest.version = 1;
manifest.source = manifest.source || "facestudio";
manifest.faces = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`done: ${ingested} ingested, ${skipped} skipped, ${manifest.faces.length} total in ${manifestPath}`);

function parseArgs(argv) {
  const out = { allowSmall: false };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--allow-small") out.allowSmall = true;
    else if (key === "--from") out.from = argv[++i];
    else if (key === "--meta") out.meta = argv[++i];
    else if (key === "--bank") out.bank = argv[++i];
  }
  return out;
}

function probeSize(body) {
  if (body.length >= 24 && body[0] === 0x89 && body.toString("ascii", 1, 4) === "PNG") {
    return { width: body.readUInt32BE(16), height: body.readUInt32BE(20) };
  }
  if (body.length > 4 && body[0] === 0xff && body[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < body.length) {
      if (body[offset] !== 0xff) return null;
      const marker = body[offset + 1];
      const length = body.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: body.readUInt16BE(offset + 5), width: body.readUInt16BE(offset + 7) };
      }
      offset += 2 + length;
    }
  }
  return null;
}
