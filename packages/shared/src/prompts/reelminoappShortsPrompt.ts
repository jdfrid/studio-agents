/**
 * Creative spec for @reelminoapp Shorts.
 * Based on prompts.chat "Viral YouTube Shorts Prompt Optimizer"
 * (https://prompts.chat/prompts/cmv8u3ofi0007kx06jghws9ya_viral-youtube-shorts-prompt-optimizer).
 *
 * The script agent reads the block between the markers and returns ScriptOutput JSON.
 * The package agent strips that block before the video model sees the brief, so the
 * "act as a producer" instructions are not sent to Veo as a shot description.
 */

export const REELMINOAPP_SHORTS_PROMPT_START = "REELMINOAPP_SHORTS_PROMPT";
export const REELMINOAPP_SHORTS_PROMPT_END = "END_REELMINOAPP_SHORTS_PROMPT";

/** Used when a product business has no city in its prompt or result line. */
export const REELMINOAPP_CITY_DEFAULT = "local";

export const REELMINOAPP_SHORTS_DEFAULT_LENGTH_SECONDS = 20;

/** Appended to the script-agent system prompt when a brief carries this spec. */
export const REELMINOAPP_SHORTS_SYSTEM_NOTE = [
  "REELMINOAPP PRODUCT SHORT: the user instructions include REELMINOAPP_SHORTS_PROMPT.",
  "That block is the creative spec. Follow its single-feature rule, opening hook, before/after, and closing on-screen CTA.",
  "Return only ScriptOutput JSON, mapped the way that prompt's Output section says.",
  "When LOCKED NARRATION is present, those lines are the voice-over, word for word, one line per scene.",
  "Do not use a generic product-ad arc, a kids reaction, or a looping last line.",
  "Do not generate the video."
].join(" ");

export type ReelminoAppShortsPromptInput = {
  businessName: string;
  businessType: string;
  city: string;
  feature: string;
  /** Seconds. Invalid or missing values become 20. */
  lengthSeconds?: number;
  /** Title the pipeline already chose. Max 60 characters upstream. */
  title?: string;
  /** Hashtags the pipeline already chose, including the leading #. */
  hashtags?: string[];
};

export type ReelminoBusinessFacts = {
  businessName: string;
  businessType: string;
  city: string;
};

/** Name, type, and city from the business strings the rotation catalog already stores. */
export function reelminoBusinessFacts(input: { label: string; prompt: string; result?: string }): ReelminoBusinessFacts {
  const businessType = input.label.replace(/\s+/g, " ").trim();
  const source = `${input.prompt} ${input.result ?? ""}`;
  const cityMatch = source.match(/\bin\s+([A-Z][\p{L}]+(?:\s+[A-Z][\p{L}]+)?)/u);
  const city = cityMatch?.[1] ?? REELMINOAPP_CITY_DEFAULT;
  const sentence = input.prompt.replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim();
  const lead = sentence.split(/\s+(?:runs|serves|is|offers|ships)\b/i)[0] ?? sentence;
  const stripped = lead.replace(/^(?:a|an)\s+/i, "").trim();
  const namedPlace = city !== REELMINOAPP_CITY_DEFAULT && new RegExp(`\\bin\\s+${escapeRegExp(city)}\\b`, "i").test(stripped);
  const businessName = namedPlace ? `${city} ${businessType}` : stripped || businessType;
  return { businessName, businessType, city };
}

export function reelminoAppShortsLength(lengthSeconds?: number): number {
  if (lengthSeconds == null || !Number.isFinite(lengthSeconds) || lengthSeconds <= 0) {
    return REELMINOAPP_SHORTS_DEFAULT_LENGTH_SECONDS;
  }
  return Math.round(lengthSeconds);
}

export function hashtagsFromDescription(description: string, limit = 3): string[] {
  const tags: string[] = [];
  for (const match of description.matchAll(/#([\p{L}\p{N}_]+)/gu)) {
    const tag = match[1];
    if (!tag) continue;
    const labeled = `#${tag}`;
    if (tags.some((item) => item.toLowerCase() === labeled.toLowerCase())) continue;
    tags.push(labeled);
    if (tags.length >= limit) break;
  }
  return tags;
}

export function reelminoAppShortsPrompt(input: ReelminoAppShortsPromptInput): string {
  const length = reelminoAppShortsLength(input.lengthSeconds);
  const businessName = input.businessName.trim() || "this business";
  const businessType = input.businessType.trim() || "business";
  const city = input.city.trim() || REELMINOAPP_CITY_DEFAULT;
  const feature = input.feature.trim() || "the Reelmino feature";
  const title = input.title?.replace(/\s+/g, " ").trim() ?? "";
  const hashtags = (input.hashtags ?? []).map((tag) => tag.trim()).filter(Boolean).slice(0, 3);
  const titleLine = title
    ? `Title is already set (max 60 characters; do not replace it): ${title}.`
    : "Title: max 60 characters, and do not put it outside the JSON.";
  const hashtagLine = hashtags.length
    ? `Hashtags are already set; do not invent others: ${hashtags.join(" ")}.`
    : "Use exactly 3 hashtags, and do not put them outside the JSON.";

  return `${REELMINOAPP_SHORTS_PROMPT_START}
Act as a viral YouTube Shorts producer for Reelmino (reelmino.com), an app that turns a business into ready-to-post short videos.

Goal: one Short that makes a small-business owner think "I need this" and visit reelmino.com.

Inputs:
- Business: ${businessName} (${businessType}, ${city})
- Reelmino feature to demo: ${feature}
- Length: ${length} seconds, vertical 9:16

Rules:
- Show ONE feature on THIS business only. No feature lists.
- 0–2s hook: the owner's pain or a surprising result, on-screen text max 6 words.
- Middle: before/after of the feature working on the real business, with timestamps per scene.
- Last 3s: the finished video result + on-screen CTA "Try it free at reelmino.com".
- For each scene give: timestamp, visuals, camera move, on-screen text, voice-over line, sound effect.
- Realistic motion and lighting, no fake UI text, no logos except Reelmino.
- Spoken voice-over is the LOCKED NARRATION when that block is present. Speak those lines word for word, in order. Do not add a subscribe line. Do not read a URL aloud.

Output:
Return only ScriptOutput JSON. Do not generate the video. Do not add a numbered list outside the JSON.
The renderer uses beats of 4, 6, or 8 seconds, so the 0–2s hook is the opening beat and the last 3s is the closing beat.
1. ${titleLine} ${hashtagLine}
2. Scene-by-scene timeline: the scenes array, in order, covering about ${length} seconds. durationSeconds is the beat length. narration is the voice-over line. Put the visuals, the camera move, and the on-screen text in both visualPrompt and veoPrompt. Hook text is at most 6 words. The last scene's visualPrompt and veoPrompt include the on-screen text "Try it free at reelmino.com". Do not put camera moves or on-screen text only in action: that field is not sent to the video model.
3. One copy-ready video-generation prompt: each scene.veoPrompt is that beat's slice of the single prompt (visuals, camera move, on-screen text, realistic motion and lighting). Keep each veoPrompt under 700 characters. Veo stays silent: no dialogue, music, or sound-effect requests in veoPrompt. Sound effects go in musicPrompt.
4. Negative prompt: the video API has no separate negative field. End every veoPrompt with "Avoid: fake UI text, unreadable letters, extra logos, watermarks, distorted hands, warped faces."
${REELMINOAPP_SHORTS_PROMPT_END}`;
}

const ONSCREEN_CTA = "Try it free at reelmino.com";

/**
 * Camera moves and on-screen text belong in visualPrompt and veoPrompt.
 * scene.action is not copied onto the timeline, so any text left there is folded in here.
 * The closing beat keeps the Reelmino CTA even when it arrived only on action.
 */
export function retainReelminoSceneDirection(input: {
  visualPrompt: string;
  veoPrompt: string;
  action?: string;
  closingBeat?: boolean;
}): { visualPrompt: string; veoPrompt: string } {
  const action = (input.action ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  let visual = input.visualPrompt.trim();
  let motion = input.veoPrompt.trim();
  if (action) {
    visual = appendOnce(visual, action);
    motion = appendOnce(motion, action);
  }
  if (input.closingBeat) {
    const line = `On-screen text: "${ONSCREEN_CTA}".`;
    visual = appendOnce(visual, line, /try it free at reelmino\.com/i);
    motion = appendOnce(motion, line, /try it free at reelmino\.com/i);
  }
  return {
    visualPrompt: visual.slice(0, 1200),
    veoPrompt: motion.slice(0, 1600)
  };
}

export function isReelminoAppShortsPrompt(text: string | null | undefined): boolean {
  return (text ?? "").includes(REELMINOAPP_SHORTS_PROMPT_START);
}

/** Drop the producer spec so a video model is not told to "act as" a producer. */
export function stripReelminoAppShortsPrompt(text: string): string {
  const start = text.indexOf(REELMINOAPP_SHORTS_PROMPT_START);
  if (start < 0) return text;
  const end = text.indexOf(REELMINOAPP_SHORTS_PROMPT_END, start);
  const cutTo = end < 0 ? text.length : end + REELMINOAPP_SHORTS_PROMPT_END.length;
  return `${text.slice(0, start)} ${text.slice(cutTo)}`.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Brief instructions with the producer spec removed, for the video-model requirements line. */
export function veoUserRequirements(instructions: string | null | undefined): string {
  return stripReelminoAppShortsPrompt(instructions ?? "").replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function appendOnce(text: string, extra: string, already?: RegExp): string {
  const base = text.trim();
  const addition = extra.replace(/\s+/g, " ").trim();
  if (!addition) return base;
  if (already ? already.test(base) : base.toLowerCase().includes(addition.toLowerCase())) return base;
  return `${base} ${addition}`.trim();
}
