import {
  facesBankCastInstruction,
  isCastVisualAnchor,
  selectFacesFromBank,
  visualPlateCount,
  type BriefInput,
  type BriefOutput,
  type CreativeOptions,
  type FaceRecord,
  type FacesBankSelection
} from "@studio/shared";
import { availableFaces, loadFacesBank, readFaceImage } from "@studio/providers";

export type FacesBankAttachPlan = {
  selection: FacesBankSelection;
  catalogSize: number;
  instruction: string;
};

export function planFacesBankForBrief(input: {
  brief: Pick<BriefInput, "title" | "sourceText" | "instructions" | "targetAudience" | "attachments" | "creative">;
  creative?: CreativeOptions;
  catalog?: FaceRecord[];
}): FacesBankAttachPlan {
  const attachments = input.brief.attachments ?? [];
  const visualish = attachments.filter((att) => att.role === "anchor" || att.role === "scene" || att.role === "product");
  const plateCount = visualPlateCount(visualish);
  const hasUserCastPhotos =
    plateCount === 0 && visualish.some((att) => att.role === "anchor" || att.role === "scene");
  const catalog = input.catalog ?? availableFaces(loadFacesBank());
  const selection = selectFacesFromBank({
    catalog,
    creative: input.creative ?? input.brief.creative,
    title: input.brief.title,
    sourceText: input.brief.sourceText,
    instructions: input.brief.instructions,
    targetAudience: input.brief.targetAudience,
    hasUserCastPhotos,
    hasProductOrLocationPlates: plateCount > 0,
    seed: `${input.brief.title}\n${input.brief.sourceText}`
  });
  return {
    selection,
    catalogSize: catalog.length,
    instruction: facesBankCastInstruction(selection.faces)
  };
}

export async function saveFacesBankAnchors(opts: {
  faces: FaceRecord[];
  loadImage?: typeof readFaceImage;
  save: (face: FaceRecord, body: Buffer, mimeType: string) => Promise<{ gcsPath: string; mimeType: string }>;
}): Promise<BriefOutput["visualAnchors"]> {
  const loadImage = opts.loadImage ?? readFaceImage;
  const anchors: BriefOutput["visualAnchors"] = [];
  for (const face of opts.faces) {
    const image = loadImage(face);
    if (!image) continue;
    const saved = await opts.save(face, image.body, image.mimeType);
    anchors.push({
      name: `${face.id}${extensionForMime(saved.mimeType)}`,
      gcsPath: saved.gcsPath,
      mimeType: saved.mimeType,
      role: "faces_bank"
    });
  }
  return anchors;
}

export function briefHasCastPhotos(visualAnchors: Array<{ role?: string }> | undefined): boolean {
  const plateCount = visualPlateCount(visualAnchors);
  return plateCount === 0 && (visualAnchors ?? []).some((anchor) => isCastVisualAnchor(anchor));
}

function extensionForMime(mimeType: string): string {
  if (mimeType === "image/png") return ".png";
  if (mimeType === "image/webp") return ".webp";
  return ".jpg";
}
