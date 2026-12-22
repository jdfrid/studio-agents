#!/usr/bin/env node
/**
 * Ingest portraits into assets/faces-bank.
 *
 *   node scripts/ingest-faces-bank.mjs --from ./export --meta ./export/faces.json
 *
 * --meta is a JSON array of face records. `file` is the source path inside --from.
 * Existing manifest entries with the same id are replaced.
 * Every written row is parsed with the same runtime schema the API/worker loader uses.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const args = parseArgs(process.argv.slice(2));
if (!args.from || !args.meta) {
  console.error("Usage: node scripts/ingest-faces-bank.mjs --from <dir> --meta <faces.json> [--bank <dir>] [--allow-small]");
  process.exit(1);
}

const { parseFaceRecord, parseFacesBankManifest } = await loadRuntimeSchema();

const bankDir = resolve(args.bank || join(process.cwd(), "assets", "faces-bank"));
const imagesDir = join(bankDir, "images");
const manifestPath = join(bankDir, "manifest.json");
mkdirSync(imagesDir, { recursive: true });

const incoming = JSON.parse(readFileSync(resolve(args.meta), "utf8"));
if (!Array.isArray(incoming)) {
  console.error("--meta must be a JSON array of face records");
  process.exit(1);
}

const existing = existsSync(manifestPath)
  ? parseFacesBankManifest(JSON.parse(readFileSync(manifestPath, "utf8")))
  : parseFacesBankManifest({ version: 1, source: "facestudio", faces: [] });
const byId = new Map(existing.faces.map((face) => [face.id, face]));

const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

let ingested = 0;
let skipped = 0;

for (const raw of incoming) {
  const id = String(raw?.id ?? "").trim();
  const sourceName = String(raw?.file ?? `${id}.jpg`);
  const sourcePath = resolve(args.from, sourceName);
  if (!existsSync(sourcePath)) {
    console.warn(`skip ${id || JSON.stringify(raw?.id)}: missing file ${sourcePath}`);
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

  const destName = `${id}${ext === ".jpeg" ? ".jpg" : ext}`;
  let record;
  try {
    record = parseFaceRecord({
      id,
      file: `images/${destName}`,
      mimeType,
      ageGroup: raw.ageGroup,
      gender: raw.gender,
      ethnicity: raw.ethnicity,
      religion: raw.religion,
      style: raw.style,
      tags: raw.tags,
      labelHe: raw.labelHe,
      labelEn: raw.labelEn,
      enabled: raw.enabled,
      ...(raw.source != null && raw.source !== "" ? { source: raw.source } : {}),
      ...(raw.notes != null && raw.notes !== "" ? { notes: raw.notes } : {})
    });
  } catch (error) {
    console.warn(`skip ${id || JSON.stringify(raw?.id)}: ${error instanceof Error ? error.message : String(error)}`);
    skipped += 1;
    continue;
  }

  copyFileSync(sourcePath, join(imagesDir, destName));
  byId.set(record.id, record);
  ingested += 1;
  console.log(`ingested ${record.id} -> images/${destName}${size ? ` (${size.width}x${size.height})` : ""}`);
}

const manifest = parseFacesBankManifest({
  version: 1,
  source: existing.source || "facestudio",
  imageConstraints: existing.imageConstraints,
  faces: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
});
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`done: ${ingested} ingested, ${skipped} skipped, ${manifest.faces.length} total in ${manifestPath}`);

async function loadRuntimeSchema() {
  const dist = resolve(process.cwd(), "packages/shared/dist/index.js");
  if (!existsSync(dist)) {
    const built = spawnSync("pnpm", ["--filter", "@studio/shared", "build"], {
      cwd: process.cwd(),
      stdio: "inherit"
    });
    if (built.status !== 0) {
      throw new Error("Could not build @studio/shared for ingest schema validation");
    }
  }
  return import(pathToFileURL(dist).href);
}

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
