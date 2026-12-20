/**
 * Shorts growth template and the checks that decide whether a Short may publish.
 * Channel copy (kitchen vs product) lives here so the growth console and the
 * script/audio agents follow the same rules.
 */

import { productLink } from "./brand.js";

export const SHORTS_TARGET_SECONDS = 20;
export const SHORTS_MIN_SECONDS = 15;
export const SHORTS_HARD_MAX_SECONDS = 25;
export const SHORTS_DEFAULT_DAILY_CAP = 3;
export const SHORTS_DUPLICATE_DAYS = 14;
export const PRODUCT_FEATURE_WINDOW_DAYS = 7;
/** Spoken last line of every Reelmino product Short. The URL itself is on the end card and in the description. */
export const PRODUCT_DEMO_CTA = "Make yours free at Reelmino dot com.";
/** Older product CTA. Still accepted so Shorts made before the result-first format keep passing. */
export const LEGACY_PRODUCT_DEMO_CTA = "Try it with your sentence - link in pinned comment.";
/** Each locked narration line fits one 4-6 second beat. */
export const PRODUCT_LINE_MAX_CHARS = 60;
/** About 12 seconds of speech, so the film with its end card stays near 20 seconds. */
export const PRODUCT_SCRIPT_MAX_WORDS = 30;
export const SHORTS_TITLE_MAX = 60;

const DANGLING_TITLE_WORDS = new Set([
  "a", "an", "the", "to", "of", "for", "in", "on", "with", "and", "or", "but", "because", "into",
  "across", "from", "at", "by", "as", "is", "are", "was", "be", "that", "this", "your", "our", "its"
]);

export type ShortsChannelKind = "kitchen" | "product";
export type ShortsGateMode = "plan" | "publish";
export type ShortsGateDecision = "publish" | "block" | "review";

export type SeriesTopic = {
  id: string;
  weight: number;
  titles: { en: string; he: string };
  hooks: { en: string; he: string };
  angles: { en: string[]; he: string[] };
};

export type ShortsGateInput = {
  mode?: ShortsGateMode;
  title: string;
  description: string;
  script: string;
  captions?: string;
  language: string;
  durationSeconds?: number | null;
  hashtags?: string[];
  recent?: Array<{ title: string; script?: string; featureId?: string; businessId?: string; publishedAt?: string }>;
  /** Titles already published on this channel, including ones older than the 14-day window. */
  publishedTitles?: string[];
  publishedToday?: number;
  dailyCap?: number;
  channel?: ShortsChannelKind;
  /** Product-channel feature demo rules. Kitchen and other channels leave this off. */
  requireProductDemo?: boolean;
  /** Optional model verdict. The offline overlap check runs when this is omitted. */
  titleVerdict?: { matches: boolean; reason: string } | null;
};

export type ShortsGateResult = {
  decision: ShortsGateDecision;
  code: "ok" | "shorts_quality" | "shorts_review" | "shorts_daily_cap";
  reasons: string[];
  title: string;
  description: string;
  hashtags: string[];
};

const HEBREW = /\p{Script=Hebrew}/gu;
const LATIN = /\p{Script=Latin}/gu;

const GENERIC_TITLES = [
  "what matters now",
  "מה כדאי לדעת עכשיו",
  "untitled",
  "new video",
  "watch this",
  "shorts",
  "video",
  "סרטון",
  "סרטון חדש"
];

const STOP = new Set([
  "the", "a", "an", "and", "or", "to", "of", "for", "in", "on", "with", "your", "you", "this", "that",
  "from", "into", "its", "it's", "is", "are", "was", "were", "be", "it", "as", "at", "by", "we", "our",
  "but", "if", "so", "not", "just", "get", "one", "how", "what", "why", "when", "who", "keep", "save",
  "now", "more", "than", "then", "them", "they", "can", "out", "day", "days", "make", "made", "video",
  "shorts", "matter", "matters", "wooden", "using", "used", "use", "new", "watch", "this", "stop",
  "של", "את", "על", "עם", "זה", "זו", "לא", "גם", "כל", "או", "אם", "יש", "מה", "איך", "למה", "אני",
  "הוא", "היא", "הם", "בין", "עוד", "רק", "אבל", "אז", "כדי", "אחד", "הזה", "הזאת", "כי"
]);

const LEAK =
  /אשה מדברת|אישה מדברת|בסגנון קליל|vertical video that follows the saved script|what matters now|user demands win|do not copy another creator|source material only|approvalmode|veoprompt|system instruction|return strictly valid json|הטקסט הבא הוא חומר גלם|בלי להשאיר את הניסוח|write a (?:title|script|description)|mandatory — do not/i;

const INTRO =
  /^(?:hey|hi|hello|welcome|what'?s up|good morning|hey guys|hi everyone|hi friends|friends)\b|^(?:שלום|היי|הי|ברוכים|היום נדבר|בסרטון הזה|צופים יקרים)|visit our website|click subscribe|link in bio|check the (?:link|description)|בקרו באתר|לחצו על הצטרפות|לחץ על הצטרפות|^logo\b/i;

export const KITCHEN_TOPICS: SeriesTopic[] = [
  {
    id: "herbs",
    weight: 5,
    titles: { en: "How to keep fresh herbs alive for weeks", he: "איך שומרים על עשבי תיבול טריים שבועות" },
    hooks: {
      en: "Stop letting your fresh herbs turn into slimy green mush in the fridge.",
      he: "תפסיקו לתת לעשבי התיבול להפוך לעיסה ירוקה במקרר."
    },
    angles: {
      en: ["Stand the stems in a glass of water and cover them loosely.", "Wrap the roots in a dry towel and skip the sealed bag."],
      he: ["מעמידים את הגבעולים בכוס מים ומכסים ברפיון.", "עוטפים את השורשים במגבת יבשה בלי שקית אטומה."]
    }
  },
  {
    id: "produce",
    weight: 5,
    titles: { en: "How to keep fresh produce crisp longer", he: "איך שומרים על ירקות פריכים יותר זמן" },
    hooks: {
      en: "Your lettuce dies in three days because the drawer is a swamp.",
      he: "החסה מתה תוך שלושה ימים כי המגירה רטובה מדי."
    },
    angles: {
      en: ["Dry the leaves, then line the drawer with a towel.", "Keep ethylene fruit out of the crisper."],
      he: ["מייבשים את העלים ומרפדים את המגירה במגבת.", "מוציאים פירות שמזרזים הבשלה מהמגירה."]
    }
  },
  {
    id: "storage",
    weight: 4,
    titles: { en: "How to store leftovers so they stay fresh", he: "איך מאחסנים שאריות כדי שיישארו טריות" },
    hooks: {
      en: "Stop stacking hot leftovers in one deep container.",
      he: "תפסיקו לדחוס שאריות חמות לקופסה אחת עמוקה."
    },
    angles: {
      en: ["Cool in a shallow box, then label the day.", "Leave one corner unsealed until the steam is gone."],
      he: ["מצננים בקופסה שטוחה ורושמים את היום.", "משאירים פינה פתוחה עד שהאדים יוצאים."]
    }
  },
  {
    id: "fridge-layout",
    weight: 4,
    titles: { en: "Where food should go in the fridge", he: "איפה כל אוכל צריך לעמוד במקרר" },
    hooks: {
      en: "Your leftovers spoil because they are on the wrong shelf.",
      he: "השאריות מתקלקלות כי הן במדף הלא נכון."
    },
    angles: {
      en: ["Ready food on top, raw meat at the bottom.", "The door is for sauces, not for milk."],
      he: ["אוכל מוכן למעלה, בשר נא למטה.", "הדלת היא לרטבים, לא לחלב."]
    }
  },
  {
    id: "kitchen-layout",
    weight: 3,
    titles: { en: "How to set up a small kitchen that works", he: "איך מסדרים מטבח קטן שעובד" },
    hooks: {
      en: "Your counter is crowded because the tools you use daily are in the back.",
      he: "השיש עמוס כי הכלים של כל יום נדחפו לאחור."
    },
    angles: {
      en: ["Keep the daily pan between the sink and the stove.", "Hang the three tools you actually reach for."],
      he: ["משאירים את המחבת היומית בין הכיור לכיריים.", "תולים את שלושת הכלים שבאמת שולפים."]
    }
  },
  {
    id: "cleaning",
    weight: 4,
    titles: { en: "How to clean a greasy stove fast", he: "איך מנקים כיריים שומניים מהר" },
    hooks: { en: "Stop scrubbing a cold greasy stove for twenty minutes.", he: "תפסיקו לקרצף כיריים קרים ושומניים עשרים דקות." },
    angles: {
      en: ["Heat the burner, then wipe with a damp cloth.", "Sprinkle salt on the spill while it is still warm."],
      he: ["מחממים את הלהבה ומנגבים במטלית לחה.", "מפזרים מלח על הכתם כשהוא עוד חם."]
    }
  },
  {
    id: "spices",
    weight: 3,
    titles: { en: "How to keep spices from going stale", he: "איך שומרים על תבלינים שלא יתייבשו" },
    hooks: { en: "Your spices taste like dust because they live above the stove.", he: "התבלינים טעימים כמו אבק כי הם מעל הכיריים." },
    angles: {
      en: ["Move the jars away from heat and light.", "Write the open date on the lid."],
      he: ["מרחיקים את הצנצנות מחום ומאור.", "רושמים את תאריך הפתיחה על המכסה."]
    }
  },
  {
    id: "bread",
    weight: 3,
    titles: { en: "How to keep bread from going stale", he: "איך שומרים על לחם שלא יתייבש" },
    hooks: { en: "Stop sealing warm bread in plastic the minute you get home.", he: "תפסיקו לאטום לחם חם בשקית ברגע שמגיעים הביתה." },
    angles: {
      en: ["Cool it first, then freeze the slices you will not eat today.", "Keep the heel on the cut face."],
      he: ["מצננים קודם ומקפיאים את הפרוסות של מחר.", "משאירים את הקצה על הפנים החתוכות."]
    }
  },
  {
    id: "eggs",
    weight: 3,
    titles: { en: "How to tell if eggs are still good", he: "איך יודעים אם הביצים עדיין טובות" },
    hooks: { en: "Stop throwing out eggs just because the carton date passed.", he: "תפסיקו לזרוק ביצים רק כי התאריך על הקרטון עבר." },
    angles: {
      en: ["Sink a raw egg in a glass of water.", "Keep the carton on a shelf, not in the door."],
      he: ["טובלים ביצה חיה בכוס מים.", "משאירים את הקרטון על מדף, לא בדלת."]
    }
  },
  {
    id: "cheese",
    weight: 3,
    titles: { en: "How to store cheese so it stays fresh", he: "איך מאחסנים גבינה כדי שתישאר טרייה" },
    hooks: { en: "Your cheese sweats because the plastic wrap is airtight.", he: "הגבינה מזיעה כי הניילון אטום לגמרי." },
    angles: {
      en: ["Wrap it in paper, then a loose bag.", "Keep a sugar cube in the box for soft cheese."],
      he: ["עוטפים בנייר ואז בשקית רפויה.", "שמים קוביית סוכר בקופסה לגבינה רכה."]
    }
  },
  {
    id: "freezer",
    weight: 3,
    titles: { en: "How to freeze soup without freezer burn", he: "איך מקפיאים מרק בלי צריבה" },
    hooks: { en: "Stop freezing soup in one giant tub.", he: "תפסיקו להקפיא מרק בקופסה ענקית אחת." },
    angles: {
      en: ["Freeze flat in a bag so it stacks.", "Leave a little headroom for the ice."],
      he: ["מקפיאים שטוח בשקית כדי שזה ייערם.", "משאירים מקום לקרח למעלה."]
    }
  },
  {
    id: "onions",
    weight: 3,
    titles: { en: "How to cut an onion without the mess", he: "איך חותכים בצל בלי בלגן" },
    hooks: { en: "Stop chasing onion layers across a wet board.", he: "תפסיקו לרדוף אחרי שכבות בצל על קרש רטוב." },
    angles: {
      en: ["Leave the root on until the last slice.", "Chill the onion for ten minutes first."],
      he: ["משאירים את השורש עד הפרוסה האחרונה.", "מקררים את הבצל עשר דקות קודם."]
    }
  },
  {
    id: "berries",
    weight: 3,
    titles: { en: "How to keep berries from molding", he: "איך שומרים על פירות יער בלי עובש" },
    hooks: { en: "Your berries mold because they went into the fridge wet.", he: "פירות היער מעפשים כי נכנסו למקרר רטובים." },
    angles: {
      en: ["Rinse in vinegar water, then dry completely.", "Store them in a paper-lined box."],
      he: ["שוטפים במים עם חומץ ומייבשים לגמרי.", "שומרים בקופסה מרופדת בנייר."]
    }
  },
  {
    id: "rice",
    weight: 3,
    titles: { en: "How to reheat rice so it stays safe", he: "איך מחממים אורז כך שיישאר בטוח" },
    hooks: { en: "Stop leaving cooked rice on the counter overnight.", he: "תפסיקו להשאיר אורז מבושל על השיש כל הלילה." },
    angles: {
      en: ["Cool it fast, then refrigerate within an hour.", "Reheat it until it is steaming hot."],
      he: ["מצננים מהר ומכניסים למקרר תוך שעה.", "מחממים עד שהוא מהביל."]
    }
  },
  {
    id: "pans",
    weight: 3,
    titles: { en: "How to stop a pan from sticking", he: "איך מונעים ממחבת להידבק" },
    hooks: { en: "Your eggs stick because the pan was not hot yet.", he: "הביצים נדבקות כי המחבת עוד לא הייתה חמה." },
    angles: {
      en: ["Heat the dry pan, then add the oil.", "Wait until a drop of water skitters."],
      he: ["מחממים מחבת יבשה ואז שמים שמן.", "מחכים עד שטיפת מים רוקדת."]
    }
  }
];

export type ProductFeature = {
  id: string;
  weight: number;
  name: string;
  aliases: string[];
  /** Title template. {Business} is the capitalized business label. Every claim must also be in the script. */
  title: string;
  /** Spoken line that names the feature exactly. Must contain the feature name or an alias. */
  line: string;
};

export type ProductBusiness = {
  id: string;
  label: string;
  /** The one sentence typed into Reelmino, shown on screen and in the comment. */
  prompt: string;
  /** Spoken opening: the finished result for this business, in the first two seconds. */
  result: string;
  /** What the finished ad shows, for the video model. */
  visual: string;
};

export const PRODUCT_FEATURES: ProductFeature[] = [
  { id: "branding", weight: 4, name: "automatic branding", aliases: ["automatic branding", "brand colors", "from a logo"], title: "{Business} ad with automatic branding from its logo", line: "Reelmino's automatic branding took the colors from its logo." },
  { id: "one-sentence", weight: 4, name: "one sentence to full video", aliases: ["one sentence to full video", "one sentence"], title: "{Business} ad: one sentence to a full video", line: "Reelmino turned one sentence into this full video." },
  { id: "aspect", weight: 1, name: "aspect-ratio switch", aliases: ["aspect-ratio switch", "aspect ratio"], title: "{Business} ad in vertical and wide with one switch", line: "Reelmino's aspect-ratio switch made it vertical and wide." },
  { id: "multilingual", weight: 1, name: "multilingual voiceover", aliases: ["multilingual voiceover", "several languages"], title: "{Business} ad with a multilingual voiceover", line: "Multilingual voiceover can redo it in Hebrew or Spanish." },
  { id: "templates", weight: 3, name: "business template", aliases: ["business templates", "business template"], title: "{Business} ad built from a business template", line: "Reelmino's business template built the whole ad." },
  { id: "before-after", weight: 3, name: "before and after", aliases: ["before and after", "plain text"], title: "{Business} ad: plain text in, video out", line: "Reelmino's before and after: plain text in, video out." },
  { id: "speed", weight: 8, name: "sixty second ad", aliases: ["60 seconds", "sixty second"], title: "{Business} video ad made in 60 seconds", line: "Reelmino made this whole ad in 60 seconds." }
];

export const PRODUCT_BUSINESSES: ProductBusiness[] = [
  { id: "bakery", label: "bakery", prompt: "Bakery in Tel Aviv runs a weekend sale.", result: "Watch this Tel Aviv bakery's weekend sale ad.", visual: "fresh pastries on a bakery counter with a bold weekend sale banner" },
  { id: "restaurant", label: "restaurant", prompt: "A family restaurant serves Tuesday pasta night.", result: "Watch this family restaurant's pasta night ad.", visual: "steaming pasta plates on a family restaurant table with a Tuesday pasta night banner" },
  { id: "real-estate", label: "real estate", prompt: "A two-bedroom apartment is for sale with a sea view.", result: "Watch this real estate ad for a sea view flat.", visual: "a bright two-bedroom apartment with a sea view balcony and a for sale banner" },
  { id: "gym", label: "gym", prompt: "A neighborhood gym offers the first month half off.", result: "Watch this gym's half-price first month ad.", visual: "a neighborhood gym floor with people training and a first month half off banner" },
  { id: "salon", label: "salon", prompt: "A hair salon runs a balayage special this week.", result: "Watch this hair salon's balayage special ad.", visual: "a stylist finishing balayage hair in a salon chair with a this week special banner" },
  { id: "ecommerce", label: "online shop", prompt: "An online shop ships linen shirts for free over fifty dollars.", result: "Watch this online shop's free shipping ad.", visual: "folded linen shirts being packed in shipping boxes with a free shipping banner" }
];

export type ProductDemo = {
  featureId: string;
  featureName: string;
  businessId: string;
  businessLabel: string;
  prompt: string;
  title: string;
  script: string;
  /** One narration line per beat, spoken verbatim. */
  lines: string[];
  /** What the finished business ad shows. */
  visual: string;
  description: string;
  comment: string;
};

export const PRODUCT_TOPICS: SeriesTopic[] = PRODUCT_FEATURES.map((feature) => {
  const sample = PRODUCT_BUSINESSES[0]!;
  const title = productTitle(feature, sample);
  return {
    id: feature.id,
    weight: feature.weight,
    titles: { en: title, he: title },
    hooks: { en: sample.prompt, he: sample.prompt },
    angles: {
      en: [`Show ${feature.name} for a ${sample.label}.`],
      he: [`Show ${feature.name} for a ${sample.label}.`]
    }
  };
});

/** Marker in brief.instructions that tells the script agent to speak these lines word for word. */
export const NARRATION_LOCK_MARKER = "LOCKED NARRATION";
const NARRATION_LOCK_END = "[end locked narration]";

/** Instruction text that locks one spoken line per scene. The script agent reads it back with lockedNarrationLines. */
export function formatNarrationLock(lines: string[]): string {
  const clean = lines.map((line) => line.replace(/[\[\]\n]+/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!clean.length) return "";
  const numbered = clean.map((line, index) => `[${index + 1}] ${line}`).join(" ");
  return `${NARRATION_LOCK_MARKER} (write exactly ${clean.length} scenes, one line per scene, spoken word for word; write the visuals to match each line): ${numbered} ${NARRATION_LOCK_END}`;
}

/** Lines locked by formatNarrationLock, in scene order. Empty when the brief has no lock. */
export function lockedNarrationLines(instructions: string | null | undefined): string[] {
  const text = instructions ?? "";
  const at = text.indexOf(NARRATION_LOCK_MARKER);
  if (at < 0) return [];
  const colon = text.indexOf(":", at);
  if (colon < 0) return [];
  const endAt = text.indexOf(NARRATION_LOCK_END, colon);
  const body = text.slice(colon + 1, endAt < 0 ? undefined : endAt);
  const lines: string[] = [];
  for (const match of body.matchAll(/\[(\d{1,2})\]\s*([^\[]+)/g)) {
    const line = (match[2] ?? "").replace(/\s+/g, " ").trim();
    if (line) lines.push(line);
  }
  return lines.slice(0, 8);
}

export function shortsNarrationRules(): string {
  return [
    "SHORTS GROWTH: the finished film is 15 to 20 seconds and must stay under 25 seconds, including the end card.",
    "Second 0 is the hook: a concrete problem or the finished visual result. No logo, no greeting, no welcome.",
    "One idea only. Two or three quick steps, each with a visible before and after.",
    "The last spoken line repeats the opening line so the video loops into itself.",
    "Do not say Visit our website, Click Subscribe, or read a URL.",
    "Every narration line is a complete sentence. Do not stop mid-sentence.",
    "Write the brand name exactly as Reelmino. Never spell a pronunciation in on-screen text."
  ].join(" ");
}

export function followCta(language: string): string {
  return language.toLowerCase().startsWith("he") ? "עקבו לטיפ אחד ביום" : "Follow for one fix a day";
}

export function productDemoComment(promptOrScript: string): string {
  const prompt = promptOrScript.split(/\n+/).map((line) => line.trim()).find(Boolean) ?? promptOrScript.trim();
  return `The one sentence behind this ad: ${prompt}\nMake yours free: ${productLink({ source: "youtube", content: "pinned-comment" })}`;
}

/** True when the script carries the product call to action (current or legacy wording). */
export function hasProductCta(script: string): boolean {
  if (/make yours free/i.test(script) && /reelmino|rihlmeenoh/i.test(script)) return true;
  return /try it with your sentence/i.test(script) && /pinned comment/i.test(script);
}

/** Feature names compared without case or hyphens, so "aspect-ratio" and "aspect ratio" both count. */
export function scriptNamesFeature(script: string, feature?: ProductFeature): boolean {
  const flat = (value: string) => value.toLowerCase().replace(/[-‐‑–]/g, " ").replace(/\s+/g, " ");
  const haystack = flat(script);
  const features = feature ? [feature] : PRODUCT_FEATURES;
  return features.some((item) => [item.name, ...item.aliases].some((alias) => haystack.includes(flat(alias))));
}

export function productTitle(feature: ProductFeature, business: ProductBusiness): string {
  const label = business.label;
  const capital = `${label[0]?.toUpperCase() ?? ""}${label.slice(1)}`;
  return fitTitle(feature.title.replaceAll("{Business}", capital).replaceAll("{business}", label));
}

/**
 * Result-first product Short: the finished ad for a real business, the exact feature that made it,
 * and the call to action. Three short lines, one per beat, spoken verbatim.
 */
export function buildProductDemo(feature: ProductFeature, business: ProductBusiness): ProductDemo {
  const title = productTitle(feature, business);
  const prompt = business.prompt.endsWith(".") ? business.prompt : `${business.prompt}.`;
  const lines = [business.result, feature.line, PRODUCT_DEMO_CTA].map((line) => line.trim());
  const script = lines.join("\n");
  const description = [
    `${business.result} ${feature.line}`,
    `The one sentence typed into Reelmino: ${prompt}`,
    `Make yours free: ${productLink({ source: "youtube", content: `${feature.id}-${business.id}` })}`,
    filterShortsHashtags([feature.id, business.id, business.label, "ai", "videoad"], "en").map((tag) => `#${tag}`).join(" ")
  ].join("\n\n");
  return {
    featureId: feature.id,
    featureName: feature.name,
    businessId: business.id,
    businessLabel: business.label,
    prompt,
    title,
    script,
    lines,
    visual: business.visual,
    description,
    comment: productDemoComment(prompt)
  };
}

/** Problems that would make the gate reject a planned product script, checked before anything is rendered. */
export function productScriptProblems(script: string, title: string): string[] {
  const problems: string[] = [];
  const lines = script.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  if (!scriptNamesFeature(script)) problems.push("no feature name");
  if (!PRODUCT_BUSINESSES.some((item) => script.toLowerCase().includes(item.label.toLowerCase()))) problems.push("no business");
  if (!hasProductCta(script)) problems.push("no call to action");
  const words = script.split(/\s+/).filter(Boolean).length;
  if (words > PRODUCT_SCRIPT_MAX_WORDS) problems.push(`${words} words is over ${PRODUCT_SCRIPT_MAX_WORDS}`);
  const long = lines.find((line) => line.length > PRODUCT_LINE_MAX_CHARS);
  if (long) problems.push(`line over ${PRODUCT_LINE_MAX_CHARS} characters: ${long}`);
  if (title.length > SHORTS_TITLE_MAX) problems.push("title over 60 characters");
  if (titleOverlap(title, script) < 0.5) problems.push("title claims words the script does not say");
  return problems;
}

export function matchProductDemo(text: string): { featureId: string; businessId: string } | null {
  const haystack = text.toLowerCase();
  const feature = [...PRODUCT_FEATURES].sort((a, b) => longestAlias(b) - longestAlias(a)).find((item) =>
    item.aliases.some((alias) => haystack.includes(alias.toLowerCase()))
  );
  const business = PRODUCT_BUSINESSES.find((item) => haystack.includes(item.label.toLowerCase()) || haystack.includes(item.prompt.toLowerCase().replace(/\.$/, "")));
  if (!feature || !business) return null;
  return { featureId: feature.id, businessId: business.id };
}

export function nextProductDemo(input: {
  recent: Array<{ featureId?: string; businessId?: string; title?: string; script?: string }>;
  salt?: number;
  multipliers?: Record<string, number>;
  preferredFeatureId?: string;
}): ProductDemo | null {
  const recentPairs = input.recent.map((item) => item.featureId && item.businessId
    ? { featureId: item.featureId, businessId: item.businessId }
    : matchProductDemo(`${item.title ?? ""}\n${item.script ?? ""}`)).filter((item): item is { featureId: string; businessId: string } => Boolean(item));
  const last = recentPairs[0];
  const ranked = [...PRODUCT_FEATURES]
    .map((feature) => ({ ...feature, weight: feature.weight * boundedMultiplier(input.multipliers?.[feature.id]) }))
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  const features = ranked.filter((feature) => feature.id !== last?.featureId);
  const pool = features.length ? features : ranked;
  const bag = pool.flatMap((feature) => Array.from({ length: Math.max(1, Math.round(feature.weight)) }, () => feature));
  const salt = input.salt ?? 0;
  for (let step = 0; step < bag.length; step += 1) {
    const indexed = bag[(salt + step) % bag.length];
    const feature = step === 0 && input.preferredFeatureId
      ? pool.find((item) => item.id === input.preferredFeatureId) ?? indexed
      : indexed;
    if (!feature) continue;
    const businesses = PRODUCT_BUSINESSES.filter((business) => {
      if (business.id === last?.businessId) return false;
      return !recentPairs.some((pair) => pair.featureId === feature.id && pair.businessId === business.id);
    });
    const choices = businesses.length ? businesses : PRODUCT_BUSINESSES.filter((business) => business.id !== last?.businessId);
    const fallback = choices.length ? choices : PRODUCT_BUSINESSES;
    const preferredBusiness = ["salon", "real-estate"];
    const ordered = [...fallback].sort((a, b) => {
      const rank = (id: string) => {
        const at = preferredBusiness.indexOf(id);
        return at === -1 ? preferredBusiness.length : at;
      };
      return rank(a.id) - rank(b.id);
    });
    const business = ordered[salt % ordered.length];
    if (!feature || !business) continue;
    const demo = buildProductDemo(feature, business);
    if (demo.title.length > SHORTS_TITLE_MAX || productScriptProblems(demo.script, demo.title).length) continue;
    return demo;
  }
  return null;
}

function longestAlias(feature: ProductFeature): number {
  return feature.aliases.reduce((max, alias) => Math.max(max, alias.length), 0);
}

function boundedMultiplier(value: number | undefined): number {
  if (value == null || !Number.isFinite(value)) return 1;
  return Math.min(2, Math.max(0.5, value));
}

/** Map the old 30-second short option onto the 20-second target. Longer cuts stay as chosen. */
export function shortsBriefSeconds(requestedSeconds: number): number {
  if (!Number.isFinite(requestedSeconds) || requestedSeconds <= 30) return SHORTS_TARGET_SECONDS;
  return Math.round(requestedSeconds);
}

export function shortsChannelTopics(kind: ShortsChannelKind): SeriesTopic[] {
  return kind === "kitchen" ? KITCHEN_TOPICS : PRODUCT_TOPICS;
}

export function textMatchesLanguage(text: string, language: string): boolean {
  const stripped = text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/#shorts\b/gi, " ")
    .replace(/\b(?:reelmino|rihlmeenoh)\b/gi, " ")
    .replace(/רילמינו/g, " ");
  const hebrew = stripped.match(HEBREW)?.length ?? 0;
  const latin = stripped.match(LATIN)?.length ?? 0;
  if (hebrew + latin === 0) return true;
  if (language.toLowerCase().startsWith("he")) return hebrew > 0 && hebrew >= latin;
  return latin > 0 && latin > hebrew;
}

function trimDanglingTitle(title: string): string {
  const words = title.split(/\s+/).filter(Boolean);
  while (words.length > 3 && DANGLING_TITLE_WORDS.has((words[words.length - 1] ?? "").toLowerCase().replace(/[^a-z]/g, ""))) {
    words.pop();
  }
  return words.join(" ");
}

export function fitTitle(title: string): string {
  const clean = title.replace(/\s+/g, " ").trim();
  if (clean.length <= SHORTS_TITLE_MAX) return trimDanglingTitle(clean);
  const cut = clean.slice(0, SHORTS_TITLE_MAX + 1);
  const space = cut.lastIndexOf(" ");
  const fitted = (space >= 12 ? cut.slice(0, space) : clean.slice(0, SHORTS_TITLE_MAX)).trim();
  return trimDanglingTitle(fitted.replace(/[\s,.:;|-]+$/g, ""));
}

/** Why a Short title is not fit to publish. Null when the title is fine. */
export function brokenShortTitle(title: string): string | null {
  const clean = title.replace(/\s+/g, " ").trim();
  if (/^an original short about\b/i.test(clean)) return "starts with An original short about";
  if (/\bfor a online\b/i.test(clean)) return "contains for a online";
  const lower = clean.toLowerCase();
  if (PRODUCT_FEATURES.some((feature) => lower.startsWith(feature.name.toLowerCase()) || lower.startsWith(`${feature.id} `) || lower === feature.id)) {
    return "starts with a feature slug";
  }
  if (/:\s+[A-Za-z][\w-]*$/.test(clean)) return "ends on a stray word";
  const last = (clean.split(/\s+/).pop() ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (DANGLING_TITLE_WORDS.has(last)) return "ends on a dangling word";
  return null;
}

export function isGenericTitle(title: string): boolean {
  const key = title.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim().toLowerCase();
  if (!key) return true;
  return GENERIC_TITLES.some((banned) => key === banned || key.startsWith(`${banned} `));
}

export function promptLeakSpans(text: string): string[] {
  const found = text.match(LEAK);
  return found?.[0] ? [found[0]] : [];
}

export function wordsOf(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/)) {
    if (raw.length < 3 || STOP.has(raw) || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

export function filterShortsHashtags(tags: string[], language: string, options?: { shorts?: boolean }): string[] {
  const hebrew = language.toLowerCase().startsWith("he");
  const seen = new Set<string>();
  const out: string[] = [];
  if (options?.shorts !== false) {
    out.push("shorts");
    seen.add("shorts");
  }
  for (const raw of tags) {
    const tag = raw.replace(/^#/, "").replace(/[^\p{L}\p{N}_]/gu, "").trim();
    if (tag.length < 3) continue;
    const key = tag.toLowerCase();
    if (STOP.has(key) || seen.has(key)) continue;
    const tagHebrew = /\p{Script=Hebrew}/u.test(tag);
    const tagLatin = /[A-Za-z]/.test(tag);
    if (hebrew && tagLatin && !tagHebrew) continue;
    if (!hebrew && tagHebrew) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= 5) break;
  }
  return out;
}

export function applyPronunciationLexicon(text: string, language: string): string {
  const spoken = language.toLowerCase().startsWith("he") ? "רילמינו" : "Rihlmeenoh";
  return text.replace(/\b(?:reel|real)[\s-]?mino\b(?!\.\w)/gi, spoken);
}

export function pronunciationStyleNote(): string {
  return 'Pronounce Rihlmeenoh as one word, stress on "mee". Never say "real mino" or "reel mino".';
}

export function withPronunciation(text: string, language: string): { text: string; style: string } {
  const next = applyPronunciationLexicon(text, language);
  const branded = next !== text || /rihlmeenoh|רילמינו/i.test(next);
  return { text: next, style: branded ? pronunciationStyleNote() : "" };
}

export function narrationFromScriptJson(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { scenes?: Array<{ narration?: unknown }> };
    return (parsed.scenes ?? [])
      .map((scene) => (typeof scene?.narration === "string" ? scene.narration.trim() : ""))
      .filter((line) => line.length > 0)
      .join("\n");
  } catch {
    return "";
  }
}

export function looksLikeNarration(text: string): boolean {
  const body = text.trim();
  if (!body) return false;
  if (body.length >= 40) return true;
  if (/[.!?]/.test(body) && body.length >= 12) return true;
  const lines = body.split(/\n+/).filter((line) => line.trim());
  return lines.length >= 2 && body.length >= 24;
}

export function contentSentences(text: string, language: string, limit = 2): string[] {
  const chunks = text
    .replace(/\r/g, "")
    .split(/\n+|(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 8 && !LEAK.test(part) && !/vertical video that follows/i.test(part));
  const matched = chunks.filter((part) => textMatchesLanguage(part, language));
  return matched.slice(0, limit).map((part) => (/[.!?]$/.test(part) ? part : `${part}.`));
}

export function shortsDescription(input: {
  title: string;
  script: string;
  language: string;
  kind: ShortsChannelKind;
  hashtags?: string[];
}): string {
  const sentences = [
    ...contentSentences(input.script, input.language, 2),
    ...contentSentences(input.title, input.language, 1)
  ].slice(0, 2);
  const hebrew = input.language.toLowerCase().startsWith("he");
  const fallback = hebrew ? "טיפ אחד שאפשר ליישם היום." : "One fix you can use today.";
  const body = sentences.length ? sentences.join(" ") : fallback;
  const closer =
    input.kind === "kitchen"
      ? hebrew
        ? "נוצר עם Reelmino."
        : "Made with Reelmino."
      : hebrew
        ? `צרו סרטון משלכם בחינם: ${productLink({ source: "youtube", content: "description" })}`
        : `Make yours free: ${productLink({ source: "youtube", content: "description" })}`;
  const tags = filterShortsHashtags(input.hashtags ?? wordsOf(`${input.title} ${sentences.join(" ")}`), input.language).map(
    (tag) => `#${tag}`
  );
  return `${body}\n\n${closer}\n\n${tags.join(" ")}`.trim();
}

export function shortsProductionNotes(input: {
  kind: ShortsChannelKind;
  language: string;
  hook?: string;
  angle?: string;
}): string {
  const hebrew = input.language.toLowerCase().startsWith("he");
  const cta = followCta(input.language);
  const shape = hebrew
    ? `אורך היעד 15 עד 20 שניות, ולא יותר מ-25. השנייה הראשונה היא בעיה מוחשית או התוצאה על המסך, בלי לוגו ובלי שלום. רעיון אחד בלבד, שניים או שלושה צעדים עם לפני ואחרי. השורה המדוברת האחרונה חוזרת על שורת הפתיחה כדי שהסרטון יתחיל מחדש. לא אומרים לבקר באתר ולא קוראים כתובת. כל משפט שלם. קריאה לפעולה, אם יש, קצרה מ-2 שניות: ${cta}.`
    : `Target length is 15 to 20 seconds, hard maximum 25. Second 0 is a concrete problem or the finished result on screen. No logo and no greeting. One idea only, two or three steps with a before and after. The last spoken line repeats the opening line so the video loops. Do not say visit our website and do not read a URL. Every sentence is complete. An optional call to action is under 2 seconds: ${cta}.`;
  const channel = input.kind === "kitchen"
    ? hebrew
      ? "פתיח למטבח: תפסיקו ואז התוצאה הרעה, או שהמוצר מת תוך כמה ימים כי."
      : "Kitchen hook: Stop, then the bad outcome, or Your item dies in a few days because."
    : hebrew
      ? "פתיח למוצר: קודם המודעה המוכנה או הדמות המדברת, ואז הכנתי את זה ממשפט אחד."
      : `Product demo, result first: 0-2s the finished ad for one real business fills the screen, no logo and no greeting. Next beat: a fast Reelmino screen while the narration names the exact feature. Last beat: the finished business video playing on a phone, and the narration says exactly: ${PRODUCT_DEMO_CTA} No trailers and no third-party characters.`;
  const given = [
    input.hook ? (hebrew ? `שורת הפתיחה המדוברת: ${input.hook}` : `Spoken opening line: ${input.hook}`) : "",
    input.angle ? (hebrew ? `הזווית החדשה: ${input.angle}` : `New angle: ${input.angle}`) : ""
  ].filter(Boolean);
  return [shape, channel, ...given].join(" ");
}

export type TopicScore = { topicId: string; views: number };

export const KITCHEN_SERIES: Array<{ id: string; name: string; topicIds: string[] }> = [
  { id: "fresh-longer", name: "Fresh Longer", topicIds: ["herbs", "produce", "storage", "bread", "cheese", "berries", "spices", "freezer", "rice"] },
  { id: "work-triangle", name: "Work Triangle", topicIds: ["kitchen-layout", "fridge-layout", "pans", "cleaning"] }
];

export const KITCHEN_WINNER_SEED: TopicScore[] = [
  { topicId: "herbs", views: 236 },
  { topicId: "produce", views: 144 },
  { topicId: "kitchen-layout", views: 100 }
];

export function seriesForTopic(topicId: string): { id: string; name: string } | null {
  const found = KITCHEN_SERIES.find((series) => series.topicIds.includes(topicId));
  return found ? { id: found.id, name: found.name } : null;
}

export function seriesEpisode(name: string, recentTitles: string[]): number {
  return recentTitles.filter((title) => title.toLowerCase().startsWith(name.toLowerCase())).length + 1;
}

export function seriesTitle(name: string, episode: number, rest: string): string {
  return fitTitle(`${name} #${episode}: ${rest}`);
}

export function subscribeLine(kind: ShortsChannelKind): string {
  return kind === "kitchen"
    ? "New kitchen tip every day - subscribe so you don't miss tomorrow's."
    : "A new Reelmino trick every day - subscribe.";
}

export function subscribeUrl(channelId: string): string {
  return `https://www.youtube.com/channel/${channelId}?sub_confirmation=1`;
}

export function followWinner(salt: number): boolean {
  return salt % 2 === 0;
}

export function mapTitleToTopic(title: string, kind: ShortsChannelKind): string | null {
  if (kind === "kitchen") {
    if (/herb/i.test(title)) return "herbs";
    if (/produce|crisp|lettuce/i.test(title)) return "produce";
    if (/triangle|layout|counter/i.test(title)) return "kitchen-layout";
    if (/leftover|fridge|storage/i.test(title)) return "storage";
  }
  const topics = shortsChannelTopics(kind);
  let best: { id: string; score: number } | null = null;
  for (const topic of topics) {
    const score = Math.max(tokenSimilarity(title, topic.titles.en), tokenSimilarity(title, topic.titles.he));
    if (!best || score > best.score) best = { id: topic.id, score };
  }
  return best && best.score >= 0.2 ? best.id : null;
}

export function rankTopicPerformance(videos: Array<{ title: string; views: number }>, kind: ShortsChannelKind): TopicScore[] {
  const totals = new Map<string, number>();
  for (const video of videos) {
    const topicId = mapTitleToTopic(video.title, kind);
    if (!topicId) continue;
    totals.set(topicId, (totals.get(topicId) ?? 0) + Math.max(0, video.views));
  }
  return [...totals.entries()].map(([topicId, views]) => ({ topicId, views })).sort((a, b) => b.views - a.views);
}

export function nextSeriesTopic(input: {
  kind: ShortsChannelKind;
  language: string;
  recentTitles: string[];
  salt?: number;
  multipliers?: Record<string, number>;
  winners?: string[];
  preferWinner?: boolean;
}): { id: string; title: string; hook: string; angle: string } | null {
  const hebrew = input.language.toLowerCase().startsWith("he");
  const lang = hebrew ? "he" : "en";
  const ranked = [...shortsChannelTopics(input.kind)]
    .map((topic) => ({ ...topic, weight: topic.weight * boundedMultiplier(input.multipliers?.[topic.id]) }))
    .sort((a, b) => b.weight - a.weight);
  const freshEnough = (topic: (typeof ranked)[number]) => {
    const title = topic.titles[lang];
    return !input.recentTitles.some((recent) => tokenSimilarity(title, recent) >= 0.6);
  };
  const winning = input.preferWinner && input.winners?.length
    ? ranked.filter((topic) => input.winners?.includes(topic.id) && freshEnough(topic))
    : [];
  const fresh = ranked.find((topic) => freshEnough(topic));
  const pool = ranked;
  const chosen = winning.length
    ? winning[(input.salt ?? 0) % winning.length]
    : (fresh ?? pool[(input.salt ?? 0) % pool.length]);
  if (!chosen) return null;
  const angles = chosen.angles[lang];
  const angle = angles[(input.salt ?? input.recentTitles.length) % angles.length] ?? angles[0] ?? "";
  return { id: chosen.id, title: chosen.titles[lang], hook: chosen.hooks[lang], angle };
}

export function tokenSimilarity(left: string, right: string): number {
  const a = new Set(wordsOf(left));
  const b = new Set(wordsOf(right));
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  const union = a.size + b.size - shared;
  return union ? shared / union : 0;
}

export function titleOverlap(title: string, content: string): number {
  const titleWords = wordsOf(title);
  if (!titleWords.length) return 0;
  const body = new Set(wordsOf(content));
  const shared = titleWords.filter((word) => body.has(word)).length;
  return shared / titleWords.length;
}

export function isNearDuplicate(input: {
  title: string;
  script: string;
  recent: Array<{ title: string; script?: string }>;
}): { match: boolean; title: string } {
  const titleKey = normalize(input.title);
  for (const recent of input.recent) {
    const recentTitle = recent.title?.trim() ?? "";
    if (!recentTitle) continue;
    if (titleKey && titleKey === normalize(recentTitle)) return { match: true, title: recentTitle };
    const titleScore = tokenSimilarity(input.title, recentTitle);
    const scriptScore = input.script && recent.script ? tokenSimilarity(input.script, recent.script) : 0;
    if (titleScore >= 0.82) return { match: true, title: recentTitle };
    if (scriptScore >= 0.75) return { match: true, title: recentTitle };
    if (titleScore >= 0.6 && scriptScore >= 0.62) return { match: true, title: recentTitle };
  }
  return { match: false, title: "" };
}

export function openingProblem(script: string): "ok" | "missing" | "intro" {
  const first = script
    .split(/\n+/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!first) return "missing";
  if (INTRO.test(first) || LEAK.test(first)) return "intro";
  return "ok";
}

const BLOCKED_TREND = /\b(official|lyrics|audio|remix|feat\.?|ft\.?|video oficial|music video|trailer|teaser|christmas|santa|taylor swift|anuel|dune|jumanji|song)\b|\|/i;
const KITCHEN_WORDS = ["herb", "produce", "lettuce", "leftover", "fridge", "kitchen", "spice", "bread", "egg", "cheese", "freezer", "soup", "onion", "berr", "rice", "pan", "stove", "food", "cook", "meal", "veget", "fruit", "sink", "oil", "salt", "fresh"];
const PRODUCT_WORDS = ["business", "marketing", "brand", "video", "advert", "reel", "content", "customer", "shop", "sale", "logo", "template", "campaign", "sentence", "עסק", "סרטון", "מותג", "שיווק", "וידאו", "לקוח"];

export function kitchenRelevantPhrase(text: string): boolean {
  const value = text.replace(/\s+/g, " ").trim();
  if (value.length < 8 || BLOCKED_TREND.test(value)) return false;
  const lower = value.toLowerCase();
  return KITCHEN_WORDS.some((word) => lower.includes(word));
}

export function productRelevantPhrase(text: string): boolean {
  const value = text.replace(/\s+/g, " ").trim();
  if (value.length < 8 || BLOCKED_TREND.test(value)) return false;
  const lower = value.toLowerCase();
  return PRODUCT_WORDS.some((word) => lower.includes(word));
}

export function topicRelevant(text: string, channel: ShortsChannelKind): boolean {
  return channel === "kitchen" ? kitchenRelevantPhrase(text) : productRelevantPhrase(text);
}

export function titleLooksLikePrompt(title: string): boolean {
  return LEAK.test(title) || /בסגנון קליל|אשה מדברת|what matters now|vertical video that follows/i.test(title);
}

export function isOnScreenPrompt(line: string): boolean {
  const key = normalizePrompt(line);
  if (key.length < 12) return false;
  return PRODUCT_BUSINESSES.some((business) => {
    const prompt = normalizePrompt(business.prompt);
    if (!prompt) return false;
    if (prompt.includes(key) || key.includes(prompt)) return true;
    const left = new Set(key.split(" ").filter((word) => word.length > 3));
    let shared = 0;
    for (const word of prompt.split(" ")) if (left.has(word)) shared += 1;
    return shared >= 3;
  });
}

export function estimateSpokenSeconds(script: string): number {
  const words = script.split(/\s+/).filter(Boolean).length;
  return Math.round((words / 2.4) * 10) / 10;
}

export function titleFromScript(script: string, fallback = ""): string {
  const line = script
    .split(/\n+/)
    .map((part) => part.trim())
    .find((part) => part && !isOnScreenPrompt(part) && !/pinned comment/i.test(part) && !/^an original short/i.test(part));
  const sentence = (line || fallback).replace(/[.!?]+$/g, "").trim();
  return fitTitle(sentence);
}

/** Keep a Short script speakable in 15–20 seconds, with a full CTA and no cut-off lines. */
export function fitShortScript(script: string, kind: ShortsChannelKind, options?: { subscribe?: boolean }): string {
  const spoken: string[] = [];
  for (const raw of script.split(/\n+/)) {
    const line = raw.trim();
    if (!line) continue;
    if (kind === "product" && isOnScreenPrompt(line)) {
      const full = PRODUCT_BUSINESSES.find((business) => isOnScreenPrompt(line) && normalizePrompt(line).split(" ").some((word) => normalizePrompt(business.prompt).includes(word) && word.length > 4));
      spoken.push(finishSentence(full?.prompt || line));
      continue;
    }
    spoken.push(finishSentence(line));
  }
  if (kind === "product" && !spoken.some((line) => hasProductCta(line))) {
    const loop = spoken.length > 1 ? spoken.pop() : undefined;
    spoken.push(PRODUCT_DEMO_CTA);
    if (loop && !hasProductCta(loop)) spoken.push(loop);
  }
  if (options?.subscribe !== false && !spoken.some((line) => /subscribe/i.test(line))) spoken.push(subscribeLine(kind));
  const capped = capWords(spoken, 46);
  return capped.join("\n");
}

function finishSentence(line: string): string {
  const clean = line.replace(/\s+/g, " ").trim();
  if (!clean) return clean;
  return /[.!?…]["'״”)]?$/.test(clean) ? clean : `${clean}.`;
}

function capWords(lines: string[], maxWords: number): string[] {
  const count = (rows: string[]) => rows.join(" ").split(/\s+/).filter(Boolean).length;
  const keep = (line: string) => /subscribe/i.test(line) || hasProductCta(line);
  const next = [...lines];
  while (next.length > 2 && count(next) > maxWords) {
    const drop = next.findIndex((line, index) => index > 0 && !keep(line));
    if (drop < 0) break;
    next.splice(drop, 1);
  }
  return next;
}

function normalizePrompt(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

export function incompleteLines(script: string): string[] {
  if (!looksLikeNarration(script)) return [];
  const bad: string[] = [];
  for (const raw of script.split(/\n+/)) {
    const line = raw.trim();
    if (!line || isOnScreenPrompt(line)) continue;
    if (/[.!?…]["'״”)]?$/.test(line)) continue;
    if (line.length < 24 && /[.!?]/.test(line)) continue;
    bad.push(line.slice(0, 80));
  }
  return bad;
}

export function evaluateShortsGate(input: ShortsGateInput): ShortsGateResult {
  const mode = input.mode ?? "publish";
  const language = input.language || "en";
  const channel = input.channel ?? "product";
  const title = fitTitle(input.title || "");
  const script = (input.script || "").trim();
  const description = (input.description || "").trim();
  const captions = (input.captions || "").trim();
  const seconds = input.durationSeconds;
  const shortForm = seconds == null || seconds <= 60;
  const hashtags = filterShortsHashtags(
    [...(input.hashtags ?? []), ...wordsOf(`${title} ${script}`)],
    language,
    { shorts: shortForm }
  );
  const reasons: string[] = [];
  const publishedToday = input.publishedToday ?? 0;
  const dailyCap = input.dailyCap ?? SHORTS_DEFAULT_DAILY_CAP;

  if (publishedToday >= dailyCap) {
    return finish("block", "shorts_daily_cap", [
      `Daily cap reached (${publishedToday}/${dailyCap} Shorts on this channel today).`
    ], title, description, hashtags, language, channel, script, shortForm);
  }

  if (title.length < 2) reasons.push("Title is empty.");
  else if (isGenericTitle(title) || titleLooksLikePrompt(title)) reasons.push(`Title is generic or looks like a prompt: ${title}.`);
  const broken = brokenShortTitle(title);
  if (broken) reasons.push(`Title is not viewer-facing (${broken}): ${title}.`);
  const published = (input.publishedTitles ?? []).some((item) => item.replace(/\s+/g, " ").trim().toLowerCase() === title.toLowerCase());
  if (published) reasons.push(`Title was already published on this channel: ${title}.`);
  if (title && /\p{Script=Hebrew}/u.test(title) && !language.toLowerCase().startsWith("he")) {
    reasons.push("Title language does not match the channel language.");
  }
  if (title.length > SHORTS_TITLE_MAX) reasons.push("Title is longer than 60 characters.");
  const leaks = unique([
    ...promptLeakSpans(title),
    ...promptLeakSpans(description),
    ...promptLeakSpans(captions),
    ...promptLeakSpans(script)
  ]);
  if (leaks[0]) reasons.push(`Prompt or instruction text leaked into the post: ${leaks[0]}.`);
  if (title && !textMatchesLanguage(title, language)) reasons.push("Title language does not match the audio language.");
  if (description && !listingLanguageOk(description, language)) {
    reasons.push("Description language does not match the audio language.");
  }
  const duplicate = isNearDuplicate({ title, script, recent: input.recent ?? [] });
  if (duplicate.match) reasons.push(`Near-duplicate of a Short from the last 14 days: ${duplicate.title}.`);
  if (input.requireProductDemo && script) {
    const named = scriptNamesFeature(script);
    const business = PRODUCT_BUSINESSES.some((item) => script.toLowerCase().includes(item.label.toLowerCase()));
    if (!named) reasons.push("Script does not name a product feature.");
    if (!business) reasons.push("Script has no concrete business example.");
    if (!hasProductCta(script)) {
      reasons.push(`Script is missing the call to action: ${PRODUCT_DEMO_CTA}`);
    }
    const featurePair = matchProductDemo(script);
    const pairDuplicate = featurePair
      ? (input.recent ?? []).find((item) => {
          const matched = item.featureId && item.businessId
            ? { featureId: item.featureId, businessId: item.businessId }
            : matchProductDemo(`${item.title}\n${item.script ?? ""}`);
          if (!matched || matched.featureId !== featurePair.featureId || matched.businessId !== featurePair.businessId) return false;
          if (!item.publishedAt) return true;
          const age = Date.now() - Date.parse(item.publishedAt);
          return Number.isFinite(age) && age >= 0 && age <= PRODUCT_FEATURE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
        })
      : undefined;
    if (pairDuplicate) reasons.push(`Same feature and business type in the last 7 days: ${pairDuplicate.title}.`);
  }

  let review = "";
  if (input.titleVerdict) {
    if (!input.titleVerdict.matches) reasons.push(`Title does not match the video: ${input.titleVerdict.reason}.`);
  } else if (script && wordsOf(script).length >= 4) {
    const overlap = titleOverlap(title, script);
    if (overlap < 0.2) reasons.push("Title does not describe the script.");
    else if (overlap < 0.34) review = "Title only partly matches the script and needs a look before it publishes.";
  }

  if (shortForm && looksLikeNarration(script)) {
    if (openingProblem(script) !== "ok") {
      reasons.push("The opening is a greeting, logo, or website pitch. Start on the problem or the result.");
    }
    const broken = incompleteLines(script);
    if (broken[0]) reasons.push(`A sentence is cut off: ${broken[0]}.`);
  }
  if (mode === "publish" && shortForm && seconds != null && Number.isFinite(seconds) && seconds > 0) {
    if (seconds > SHORTS_HARD_MAX_SECONDS + 0.4) {
      reasons.push(`Duration ${trimSeconds(seconds)}s is over the 25 second maximum.`);
    } else if (seconds < 8) {
      reasons.push(`Duration ${trimSeconds(seconds)}s is too short to be a complete Short.`);
    }
  }

  if (reasons.length) {
    return finish("block", "shorts_quality", reasons, title, description, hashtags, language, channel, script, shortForm);
  }
  if (review) {
    return finish("review", "shorts_review", [`Needs approval: ${review}`], title, description, hashtags, language, channel, script, shortForm);
  }
  return finish("publish", "ok", [], title, description, hashtags, language, channel, script, shortForm);
}

function finish(
  decision: ShortsGateDecision,
  code: ShortsGateResult["code"],
  reasons: string[],
  title: string,
  description: string,
  hashtags: string[],
  language: string,
  channel: ShortsChannelKind,
  script: string,
  shortForm: boolean
): ShortsGateResult {
  const cleaned = decision === "block" || !shortForm
    ? description
    : shortsDescription({ title, script: script || description, language, kind: channel, hashtags });
  return { decision, code, reasons, title, description: cleaned, hashtags };
}

function listingLanguageOk(description: string, language: string): boolean {
  const prose = description
    .replace(/#\S+/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\b(?:reelmino|rihlmeenoh)\b/gi, " ")
    .replace(/רילמינו/g, " ");
  return textMatchesLanguage(prose, language);
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

function unique(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function trimSeconds(value: number): string {
  return String(Math.round(value * 10) / 10);
}
