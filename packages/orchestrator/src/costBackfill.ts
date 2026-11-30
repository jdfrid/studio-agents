import { prisma, Prisma } from "@studio/infra-prisma";
import { computeCostAmounts, type CostActivityType, type CostBilledUnit } from "@studio/shared";

const KINDS = ["voice_clip", "scene_reference_frame", "music_track", "brief_output", "script_output"] as const;

type Fill = {
  activity: CostActivityType;
  unit: CostBilledUnit;
  sceneId: string | null;
  model: string | null;
};

/** One-time fill for Gemini calls that were billed but never stored, because the token unit was rejected. */
export async function backfillMissingGeminiCosts(): Promise<number> {
  const artifacts = await prisma.artifact.findMany({
    where: { kind: { in: [...KINDS] } },
    select: { id: true, runId: true, stage: true, kind: true, createdAt: true, metadata: true, run: { select: { tenantId: true } } },
    orderBy: { createdAt: "asc" }
  });
  const existing = await prisma.costEvent.findMany({
    where: { activityType: { in: ["gemini_tts", "gemini_image", "gemini_text", "gemini_music"] } },
    select: { runId: true, activityType: true, sceneId: true, metadata: true }
  });
  const seenArtifacts = new Set<string>();
  const existingCounts = new Map<string, number>();
  for (const row of existing) {
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    if (typeof meta.artifactId === "string") seenArtifacts.add(meta.artifactId);
    const key = `${row.runId}|${row.activityType}|${row.sceneId ?? ""}`;
    existingCounts.set(key, (existingCounts.get(key) ?? 0) + 1);
  }

  const rows: Prisma.CostEventCreateManyInput[] = [];
  for (const artifact of artifacts) {
    if (seenArtifacts.has(artifact.id)) continue;
    const meta = (artifact.metadata ?? {}) as Record<string, unknown>;
    const fill = classify(artifact.kind, meta);
    if (!fill) continue;
    const key = `${artifact.runId}|${fill.activity}|${fill.sceneId ?? ""}`;
    const already = existingCounts.get(key) ?? 0;
    if (already > 0) {
      existingCounts.set(key, already - 1);
      continue;
    }
    const priced = computeCostAmounts(fill.activity, 1, {
      model: fill.model ?? undefined,
      pricingSource: "estimate"
    });
    rows.push({
      tenantId: artifact.run.tenantId,
      runId: artifact.runId,
      stage: artifact.stage,
      activityType: fill.activity,
      sceneId: fill.sceneId,
      model: fill.model,
      startedAt: artifact.createdAt,
      billedUnits: 1,
      unit: fill.unit as Prisma.CostEventCreateManyInput["unit"],
      costUsd: priced.costUsd,
      costNis: priced.costNis,
      charged: "yes",
      metadata: {
        artifactId: artifact.id,
        pricingSource: "estimate",
        backfill: true
      }
    });
    seenArtifacts.add(artifact.id);
  }

  const size = 100;
  for (let i = 0; i < rows.length; i += size) {
    await prisma.costEvent.createMany({ data: rows.slice(i, i + size) });
  }
  return rows.length;
}

function classify(kind: string, metadata: Record<string, unknown>): Fill | null {
  const model = typeof metadata.model === "string" ? metadata.model : null;
  const provider = typeof metadata.provider === "string" ? metadata.provider.toLowerCase() : "";
  const sceneId = typeof metadata.sceneId === "string" ? metadata.sceneId : null;
  const name = (model ?? "").toLowerCase();
  const gemini = provider.includes("gemini") || provider.includes("google") || name.includes("gemini") || name.includes("lyria");
  if (kind === "voice_clip") {
    if (!gemini) return null;
    return { activity: "gemini_tts", unit: "tts_call", sceneId, model };
  }
  if (kind === "scene_reference_frame") {
    if (!gemini) return null;
    return { activity: "gemini_image", unit: "image_call", sceneId, model };
  }
  if (kind === "music_track") {
    if (!gemini) return null;
    return { activity: "gemini_music", unit: "music_seconds", sceneId: null, model };
  }
  if (kind === "brief_output") return { activity: "gemini_text", unit: "text_call", sceneId: "brief", model };
  if (kind === "script_output") return { activity: "gemini_text", unit: "text_call", sceneId: "script", model };
  return null;
}
