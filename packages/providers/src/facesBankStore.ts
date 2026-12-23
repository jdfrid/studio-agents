import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FacesBankManifestSchema,
  type FaceRecord,
  type FacesBankManifest
} from "@studio/shared";

export type LoadedFace = FaceRecord & {
  absolutePath: string;
  available: boolean;
};

export type LoadedFacesBank = {
  dir: string;
  manifest: FacesBankManifest;
  faces: LoadedFace[];
};

const DEFAULT_RELATIVE = join("assets", "faces-bank");

export function resolveFacesBankDir(explicit?: string | null): string {
  const fromEnv = explicit?.trim() || process.env.FACES_BANK_DIR?.trim();
  if (fromEnv) return resolve(fromEnv);

  const candidates = [
    resolve(process.cwd(), DEFAULT_RELATIVE),
    resolve(process.cwd(), "..", DEFAULT_RELATIVE),
    resolve(process.cwd(), "..", "..", DEFAULT_RELATIVE),
    resolve("/app", DEFAULT_RELATIVE)
  ];

  try {
    const here = dirname(fileURLToPath(import.meta.url));
    candidates.push(resolve(here, "..", "..", "..", DEFAULT_RELATIVE));
    candidates.push(resolve(here, "..", "..", "..", "..", DEFAULT_RELATIVE));
  } catch {
    // import.meta.url is unavailable in some test runners
  }

  for (const candidate of candidates) {
    if (existsSync(join(candidate, "manifest.json"))) return candidate;
  }
  return candidates[0]!;
}

export function loadFacesBank(dir = resolveFacesBankDir()): LoadedFacesBank {
  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) {
    return {
      dir,
      manifest: FacesBankManifestSchema.parse({ version: 1, faces: [] }),
      faces: []
    };
  }
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  const manifest = FacesBankManifestSchema.parse(raw);
  const faces: LoadedFace[] = manifest.faces.map((face) => {
    const absolutePath = isAbsolute(face.file) ? face.file : resolve(dir, face.file);
    return {
      ...face,
      absolutePath,
      available: face.enabled !== false && existsSync(absolutePath)
    };
  });
  return { dir, manifest, faces };
}

export function availableFaces(bank = loadFacesBank()): FaceRecord[] {
  return bank.faces.filter((face) => face.available).map(({ absolutePath: _p, available: _a, ...face }) => face);
}

export function readFaceImage(
  face: Pick<FaceRecord, "id" | "file" | "mimeType">,
  dir = resolveFacesBankDir()
): { body: Buffer; mimeType: string; absolutePath: string } | null {
  const absolutePath = isAbsolute(face.file) ? face.file : resolve(dir, face.file);
  if (!existsSync(absolutePath)) return null;
  return {
    body: readFileSync(absolutePath),
    mimeType: face.mimeType || "image/jpeg",
    absolutePath
  };
}

export function findLoadedFace(id: string, bank = loadFacesBank()): LoadedFace | undefined {
  return bank.faces.find((face) => face.id === id);
}
