import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * On-screen branding for the TikTok copy of a Short. It is an ffmpeg overlay on the finished mp4,
 * so it adds no render cost: a small reelmino.com mark all the way through, a hook line over the
 * first seconds and a big end card ("Make yours free -> reelmino.com") over the last two.
 * Text sits inside TikTok's safe zones: clear of the top bar, the bottom caption block and the
 * right-hand button column.
 */

export type BrandStyle = "product" | "watermark";

export type VideoSize = { width: number; height: number; duration: number };

const FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf"
];

const HOOKS = [
  "I typed 1 sentence about my {n} ↓",
  "This {n} ad took 1 sentence",
  "1 sentence → {n} ad, done",
  "No crew. No editor. Just 1 sentence ↓",
  "Watch 1 sentence turn into this {n} ad",
  "I made this {n} ad from 1 sentence ↓"
];

const BUSINESS_NOUNS: Array<[RegExp, string]> = [
  [/bakery/i, "bakery"],
  [/restaurant|pasta/i, "restaurant"],
  [/real estate|apartment|property/i, "apartment"],
  [/\bgym\b|fitness/i, "gym"],
  [/salon|hair|balayage/i, "salon"],
  [/online shop|e-?commerce|\bshop\b|store/i, "online shop"]
];

export function brandFontPath(): string | null {
  const configured = process.env.TIKTOK_BRAND_FONT?.trim();
  for (const candidate of [configured, ...FONT_CANDIDATES]) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

export function brandingEnabled(): boolean {
  const raw = process.env.TIKTOK_BRANDING?.trim().toLowerCase();
  return !raw || !["0", "false", "off", "no"].includes(raw);
}

export function businessNoun(title: string): string {
  return BUSINESS_NOUNS.find(([pattern]) => pattern.test(title))?.[1] ?? "business";
}

function hash(seed: string): number {
  let value = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    value ^= seed.charCodeAt(index);
    value = Math.imul(value, 16777619) >>> 0;
  }
  return value >>> 0;
}

/** One hook per Short. The seed (the job id) rotates both the line and the business wording. */
export function hookFor(title: string, seed: string): string {
  return HOOKS[hash(seed) % HOOKS.length]!.replace("{n}", businessNoun(title));
}

export function wrapText(text: string, maxChars: number): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && `${line} ${word}`.length > maxChars) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.join("\n");
}

type TextLayer = {
  file: string;
  text?: string;
  size: number;
  y: number | string;
  color?: string;
  box?: string;
  enable?: string;
  x?: string;
};

function boxBorder(size: number): number {
  return Math.round(size * 0.28);
}

/**
 * One layer per line, each centred on its own. The ffmpeg 5 that ships with Debian cannot centre the
 * lines of a multi-line drawtext, and the boxes of neighbouring lines meet without a gap.
 */
export function lineLayers(name: string, text: string, layer: Omit<TextLayer, "file">): Array<{ name: string; text: string; layer: Omit<TextLayer, "file"> }> {
  const lines = text.split("\n");
  const pitch = Math.round(layer.size * 1.2 + (layer.box ? boxBorder(layer.size) * 2 : layer.size * 0.15));
  return lines.map((line, index) => ({ name: `${name}${index}`, text: line, layer: { ...layer, y: Number(layer.y) + index * pitch } }));
}

function px(value: number): number {
  return Math.max(1, Math.round(value));
}

function textFilter(layer: TextLayer, font: string): string {
  const parts = [
    `fontfile=${font}`,
    `textfile=${layer.file}`,
    `fontsize=${layer.size}`,
    `fontcolor=${layer.color ?? "white"}`,
    `x=${layer.x ?? "(w-text_w)/2"}`,
    `y=${layer.y}`,
  ];
  if (layer.box) parts.push("box=1", `boxcolor=${layer.box}`, `boxborderw=${boxBorder(layer.size)}`);
  if (layer.enable) parts.push(`enable='${layer.enable}'`);
  return `drawtext=${parts.join(":")}`;
}

/** Text layers and the end-card box for one video size. Pure, so the layout is testable. */
export function brandLayers(
  size: VideoSize,
  input: { style: BrandStyle; hook?: string; endSeconds?: number }
): { layers: Array<{ name: string; text: string; layer: Omit<TextLayer, "file"> }>; endBox: string | null } {
  const { width: w, height: h, duration } = size;
  const layers: Array<{ name: string; text: string; layer: Omit<TextLayer, "file"> }> = [];
  layers.push({
    name: "mark",
    text: "reelmino.com",
    layer: { size: px(w * 0.04), y: `${px(h * 0.7)}`, x: `${px(w * 0.04)}`, color: "white@0.9", box: "black@0.35" }
  });
  if (input.style !== "product") return { layers, endBox: null };
  const endSeconds = input.endSeconds ?? 2;
  const endStart = Math.max(duration * 0.6, duration - endSeconds).toFixed(2);
  const endEnable = `gte(t,${endStart})`;
  if (input.hook) {
    layers.push(...lineLayers("hook", wrapText(input.hook, 18), { size: px(w * 0.062), y: px(h * 0.19), box: "black@0.6", enable: `between(t,0,2.8)` }));
  }
  layers.push(
    { name: "end1", text: "Make yours free", layer: { size: px(w * 0.085), y: `${px(h * 0.34)}`, enable: endEnable } },
    { name: "end2", text: "→ reelmino.com", layer: { size: px(w * 0.095), y: `${px(h * 0.44)}`, color: "0x60a5fa", enable: endEnable } },
    ...lineLayers("end3", wrapText("Type 1 sentence. Get your video ad.", 24), { size: px(w * 0.042), y: px(h * 0.56), color: "white@0.85", enable: endEnable })
  );
  return { layers, endBox: `drawbox=x=0:y=0:w=iw:h=ih:color=0x0b1020@0.98:t=fill:enable='${endEnable}'` };
}

function run(binary: string, args: string[], timeoutMs = 180_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${binary} failed: ${String(stderr || error.message).slice(-300)}`));
      else resolve(String(stdout));
    });
  });
}

export async function probeVideo(file: string): Promise<VideoSize> {
  const out = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", file], 30_000);
  const data = JSON.parse(out) as { streams?: Array<{ width?: number; height?: number }>; format?: { duration?: string } };
  const width = Number(data.streams?.[0]?.width);
  const height = Number(data.streams?.[0]?.height);
  const duration = Number(data.format?.duration);
  if (!(width > 0 && height > 0 && duration > 0)) throw new Error("ffprobe returned no video size");
  return { width, height, duration };
}

async function writeLayers(
  dir: string,
  layers: ReturnType<typeof brandLayers>["layers"],
  font: string
): Promise<string[]> {
  const filters: string[] = [];
  for (const item of layers) {
    const file = path.join(dir, `${item.name}.txt`);
    await writeFile(file, item.text, "utf8");
    filters.push(textFilter({ ...item.layer, file }, font));
  }
  return filters;
}

/**
 * Writes a branded copy of `inputPath` into a temp folder and returns its path (the caller removes
 * the folder with `cleanup`). Throws when ffmpeg or the font is missing; callers fall back to the
 * original file.
 */
export async function brandVideoForTikTok(input: {
  inputPath: string;
  title: string;
  seed: string;
  style: BrandStyle;
}): Promise<{ file: string; hook: string; cleanup: () => Promise<void> }> {
  const font = brandFontPath();
  if (!font) throw new Error("no font for the on-screen branding");
  const size = await probeVideo(input.inputPath);
  const hook = input.style === "product" ? hookFor(input.title, input.seed) : "";
  const plan = brandLayers(size, { style: input.style, hook });
  const dir = await mkdtemp(path.join(tmpdir(), "tiktok-brand-"));
  try {
    const textFilters = await writeLayers(dir, plan.layers, font);
    const chain: string[] = [];
    const mark = textFilters[0]!;
    chain.push(mark);
    const rest = textFilters.slice(1);
    // Order matters: the hook is drawn first, then the end-card box covers the video, then the end text.
    const hookFilters = rest.filter((_, index) => plan.layers[index + 1]?.name.startsWith("hook"));
    const endFilters = rest.filter((_, index) => plan.layers[index + 1]?.name.startsWith("end"));
    chain.push(...hookFilters);
    if (plan.endBox) chain.push(plan.endBox, ...endFilters);
    const out = path.join(dir, "tiktok.mp4");
    await run("ffmpeg", [
      "-v", "error", "-y", "-i", input.inputPath,
      "-vf", chain.join(","),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
      "-c:a", "copy", "-movflags", "+faststart", out
    ]);
    return { file: out, hook, cleanup: () => rm(dir, { recursive: true, force: true }) };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

export const CAROUSEL_CAPTIONS = [
  "1 sentence → this ad",
  "1. Type one sentence about your business",
  "2. Reelmino writes, shoots and edits it",
  "3. Your video ad is ready"
];

/**
 * Photo carousel for TikTok: four stills from a finished Short with step captions, then a
 * reelmino.com card. Returns jpg paths (1080x1920) in slide order, with a `cleanup`.
 */
export async function carouselFramesFromVideo(input: {
  inputPath: string;
  title: string;
}): Promise<{ files: string[]; cleanup: () => Promise<void> }> {
  const font = brandFontPath();
  if (!font) throw new Error("no font for the carousel");
  const size = await probeVideo(input.inputPath);
  const width = 1080;
  const height = 1920;
  const dir = await mkdtemp(path.join(tmpdir(), "tiktok-carousel-"));
  try {
    const body = Math.max(1, size.duration - 3);
    const times = [0.05, 0.35, 0.65, 0.92].map((fraction) => Math.min(size.duration - 0.2, Math.max(0.1, body * fraction)));
    const files: string[] = [];
    for (let index = 0; index < CAROUSEL_CAPTIONS.length; index += 1) {
      const markFile = path.join(dir, `mark${index}.txt`);
      await writeFile(markFile, "reelmino.com", "utf8");
      const captionLayers = lineLayers("caption", wrapText(CAROUSEL_CAPTIONS[index]!, index === 0 ? 14 : 20), { size: index === 0 ? 100 : 66, y: 400, box: "black@0.62" });
      const captionFilters = await writeLayers(dir, captionLayers.map((item) => ({ ...item, name: `${item.name}-${index}` })), font);
      const filter = [
        `scale=${width}:${height}:force_original_aspect_ratio=increase`,
        `crop=${width}:${height}`,
        ...captionFilters,
        textFilter({ file: markFile, size: 44, x: "60", y: "1340", color: "white@0.9", box: "black@0.35" }, font)
      ].join(",");
      const out = path.join(dir, `slide${index + 1}.jpg`);
      await run("ffmpeg", ["-v", "error", "-y", "-ss", times[index]!.toFixed(2), "-i", input.inputPath, "-frames:v", "1", "-vf", filter, "-q:v", "3", out]);
      files.push(out);
    }
    const endFiles = ["Make yours free", "→ reelmino.com", "Your first video is free"];
    const sizes = [96, 110, 54];
    const ys = [620, 760, 960];
    const colors = ["white", "0x60a5fa", "white@0.85"];
    const parts: string[] = [];
    for (let index = 0; index < endFiles.length; index += 1) {
      const file = path.join(dir, `end${index}.txt`);
      await writeFile(file, endFiles[index]!, "utf8");
      parts.push(textFilter({ file, size: sizes[index]!, y: String(ys[index]), color: colors[index] }, font));
    }
    const endOut = path.join(dir, "slide5.jpg");
    await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=0x0b1020:s=${width}x${height}:d=1`, "-frames:v", "1", "-vf", parts.join(","), "-q:v", "3", endOut]);
    files.push(endOut);
    return { files, cleanup: () => rm(dir, { recursive: true, force: true }) };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

export async function readFileBytes(file: string): Promise<Uint8Array> {
  return readFile(file);
}

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}
