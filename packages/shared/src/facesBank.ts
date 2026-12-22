import { z } from "zod";
import type { CreativeOptions } from "./creativeOptions.js";
import { voiceAgeFromCreative, voiceSexFromCreative } from "./creativeOptions.js";

export const FACE_AGE_GROUPS = ["child", "young_adult", "adult", "elderly"] as const;
export const FACE_GENDERS = ["male", "female"] as const;
export const FACE_ETHNICITIES = [
  "black",
  "white",
  "east_asian",
  "south_asian",
  "middle_eastern",
  "hispanic",
  "mixed",
  "other"
] as const;
export const FACE_RELIGIONS = [
  "none",
  "jewish",
  "jewish_orthodox",
  "jewish_haredi",
  "muslim",
  "christian",
  "christian_orthodox",
  "hindu",
  "buddhist",
  "sikh",
  "other"
] as const;
export const FACE_STYLES = ["everyday", "professional", "quirky", "religious", "traditional"] as const;
export const FACE_MODES = ["auto", "off", "explicit"] as const;

export type FaceAgeGroup = (typeof FACE_AGE_GROUPS)[number];
export type FaceGender = (typeof FACE_GENDERS)[number];
export type FaceEthnicity = (typeof FACE_ETHNICITIES)[number];
export type FaceReligion = (typeof FACE_RELIGIONS)[number];
export type FaceStyle = (typeof FACE_STYLES)[number];
export type FaceMode = (typeof FACE_MODES)[number];

export const FacesBankImageConstraintsSchema = z.object({
  formats: z.array(z.string()).default(["image/jpeg", "image/png", "image/webp"]),
  minWidth: z.number().int().positive().default(512),
  minHeight: z.number().int().positive().default(512),
  recommendedWidth: z.number().int().positive().default(1024),
  recommendedHeight: z.number().int().positive().default(1024),
  preferredAspect: z.string().default("1:1 or 3:4 portrait, face centered, plain background")
});
export type FacesBankImageConstraints = z.infer<typeof FacesBankImageConstraintsSchema>;

export const FaceRecordSchema = z.object({
  id: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9._-]*$/i, "Face id must be a slug"),
  file: z.string().min(1).max(240),
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]).default("image/jpeg"),
  ageGroup: z.enum(FACE_AGE_GROUPS),
  gender: z.enum(FACE_GENDERS),
  ethnicity: z.enum(FACE_ETHNICITIES),
  religion: z.enum(FACE_RELIGIONS).default("none"),
  style: z.enum(FACE_STYLES).default("everyday"),
  tags: z.array(z.string().min(1).max(40)).max(40).default([]),
  labelHe: z.string().min(1).max(120),
  labelEn: z.string().min(1).max(120),
  enabled: z.boolean().default(true),
  source: z.string().max(80).optional(),
  notes: z.string().max(400).optional()
});
export type FaceRecord = z.infer<typeof FaceRecordSchema>;

export const FacesBankManifestSchema = z.object({
  version: z.literal(1).default(1),
  source: z.string().max(80).default("facestudio"),
  imageConstraints: FacesBankImageConstraintsSchema.default({}),
  faces: z.array(FaceRecordSchema).default([])
});
export type FacesBankManifest = z.infer<typeof FacesBankManifestSchema>;

/** Runtime parsers shared by the API/worker loader and the ingest script. */
export function parseFaceRecord(input: unknown): FaceRecord {
  return FaceRecordSchema.parse(input);
}

export function parseFacesBankManifest(input: unknown): FacesBankManifest {
  return FacesBankManifestSchema.parse(input);
}

export type FaceMatchAttributes = {
  ageGroup?: FaceAgeGroup;
  gender?: FaceGender;
  ethnicity?: FaceEthnicity;
  religion?: FaceReligion;
  style?: FaceStyle;
  tags: string[];
};

export type FacesBankSkipReason =
  | "mode_off"
  | "user_cast_photos"
  | "product_or_location_plates"
  | "no_person_needed"
  | "bank_empty"
  | "no_match";

export type FacesBankSelection = {
  faces: FaceRecord[];
  reason: "explicit_id" | "explicit_attributes" | "content_match" | FacesBankSkipReason;
  attributes: FaceMatchAttributes;
  neededCount: number;
};

export type FacesBankSelectInput = {
  catalog: FaceRecord[];
  creative?: CreativeOptions | null;
  title?: string | null;
  sourceText?: string | null;
  instructions?: string | null;
  summary?: string | null;
  visualDirection?: string | null;
  targetAudience?: string | null;
  hasUserCastPhotos?: boolean;
  hasProductOrLocationPlates?: boolean;
  seed?: string | null;
};

const PERSON_CHARACTER_TYPES = new Set([
  "לקוח",
  "עובד",
  "בעל עסק",
  "קריין",
  "מומחה",
  "ילד",
  "הורה",
  "מורה",
  "תלמיד",
  "רופא",
  "משפיען",
  "מגיש",
  "משפחה",
  "זוג",
  "צוות",
  "חרדי",
  "היפי",
  "נזיר",
  "דיג'יי"
]);

const NO_PERSON_CHARACTER_TYPES = new Set(["ללא דמות", "דמות מצוירת", "דמות לגו", "קמע מותג"]);

export function isCastVisualAnchor(anchor: { role?: string | null }): boolean {
  const role = anchor.role ?? "anchor";
  return role === "anchor" || role === "faces_bank";
}

export function facesBankCastInstruction(
  faces: Array<{
    labelEn: string;
    gender: string;
    ageGroup: string;
    ethnicity: string;
    religion: string;
    style: string;
  }>
): string {
  if (!faces.length) return "";
  const described = faces
    .map((face, index) => {
      const slot = faces.length > 1 ? `Cast ${index === 0 ? "A" : "B"}` : "Cast";
      return `${slot}: ${face.labelEn} (${face.gender}, ${face.ageGroup}, ${face.ethnicity}${
        face.religion && face.religion !== "none" ? `, ${face.religion}` : ""
      }, ${face.style})`;
    })
    .join("; ");
  return `FACES BANK photos define the on-screen cast identity. Keep those exact faces. ${described}. Location, weather, and wardrobe follow the brief — do not copy the portrait background.`;
}

export function inferFaceAttributes(input: FacesBankSelectInput): FaceMatchAttributes {
  const creative = input.creative ?? undefined;
  const blob = contentBlob(input);
  const tags = new Set<string>();

  const gender =
    faceGenderFromCreative(creative) ??
    inferGenderFromText(blob) ??
    (voiceSexFromCreative(creative) as FaceGender | undefined);

  const ageGroup =
    faceAgeFromCreative(creative) ??
    inferAgeFromText(blob) ??
    (voiceAgeFromCreative(creative) === "child" || voiceAgeFromCreative(creative) === "baby"
      ? "child"
      : undefined);

  const ethnicity = inferEthnicityFromText(blob);
  const religion = inferReligionFromText(blob) ?? religionFromCharacterType(creative?.characterType);
  const style =
    inferStyleFromText(blob) ??
    styleFromCharacterType(creative?.characterType) ??
    (religion && religion !== "none" ? "religious" : undefined);

  if (ageGroup) tags.add(ageGroup);
  if (gender) tags.add(gender);
  if (ethnicity) tags.add(ethnicity);
  if (religion && religion !== "none") tags.add(religion);
  if (style) tags.add(style);
  if (creative?.characterType) tags.add(creative.characterType);

  return {
    ...(ageGroup ? { ageGroup } : {}),
    ...(gender ? { gender } : {}),
    ...(ethnicity ? { ethnicity } : {}),
    ...(religion ? { religion } : {}),
    ...(style ? { style } : {}),
    tags: [...tags]
  };
}

export function contentNeedsPerson(input: FacesBankSelectInput): boolean {
  const creative = input.creative ?? undefined;
  if (creative?.faceMode === "off") return false;
  if (creative?.faceId?.trim() || creative?.faceIdB?.trim()) return true;
  if (creative?.faceMode === "explicit") return true;
  if (creative?.preferHeygenDub === "on") return true;
  if (creative?.filmTemplate === "testimonial") return true;
  if (creative?.ageGroup) return true;
  const characterType = creative?.characterType?.trim();
  if (characterType && NO_PERSON_CHARACTER_TYPES.has(characterType)) return false;
  if (characterType && PERSON_CHARACTER_TYPES.has(characterType)) return true;
  if (voiceAgeFromCreative(creative)) return true;

  const blob = contentBlob(input);
  if (NO_PERSON_RE.test(blob) && !STRONG_PERSON_RE.test(blob)) return false;
  return PERSON_RE.test(blob);
}

export function neededFaceCount(input: FacesBankSelectInput): number {
  if (input.creative?.faceIdB?.trim()) return 2;
  const blob = contentBlob(input);
  const characterType = input.creative?.characterType?.trim() ?? "";
  if (characterType === "זוג" || characterType === "משפחה" || characterType === "צוות") return 2;
  if (TWO_PERSON_RE.test(blob)) return 2;
  return 1;
}

export function selectFacesFromBank(input: FacesBankSelectInput): FacesBankSelection {
  const attributes = inferFaceAttributes(input);
  const neededCount = neededFaceCount(input);
  const enabled = input.catalog.filter((face) => face.enabled !== false);

  if (input.creative?.faceMode === "off") {
    return { faces: [], reason: "mode_off", attributes, neededCount };
  }
  if (input.hasUserCastPhotos) {
    return { faces: [], reason: "user_cast_photos", attributes, neededCount };
  }
  if (input.hasProductOrLocationPlates && !input.creative?.faceId?.trim()) {
    return { faces: [], reason: "product_or_location_plates", attributes, neededCount };
  }
  if (!contentNeedsPerson(input)) {
    return { faces: [], reason: "no_person_needed", attributes, neededCount };
  }
  if (!enabled.length) {
    return { faces: [], reason: "bank_empty", attributes, neededCount };
  }

  const explicitIds = [input.creative?.faceId, input.creative?.faceIdB]
    .map((id) => id?.trim())
    .filter((id): id is string => Boolean(id));
  if (explicitIds.length) {
    const picked: FaceRecord[] = [];
    for (const id of explicitIds) {
      const match = enabled.find((face) => face.id === id);
      if (match && !picked.some((face) => face.id === match.id)) picked.push(match);
    }
    if (picked.length) {
      return { faces: picked.slice(0, 2), reason: "explicit_id", attributes, neededCount: picked.length };
    }
  }

  const ranked = rankFaces(enabled, attributes, input.seed ?? contentBlob(input));
  const faces = pickDiverseFaces(ranked, neededCount, attributes);
  if (!faces.length) {
    return { faces: [], reason: "no_match", attributes, neededCount };
  }
  const explicitAttrs = Boolean(
    input.creative?.faceMode === "explicit" ||
      input.creative?.ageGroup ||
      input.creative?.characterType ||
      input.creative?.voiceGender
  );
  return {
    faces,
    reason: explicitAttrs ? "explicit_attributes" : "content_match",
    attributes,
    neededCount
  };
}

function rankFaces(catalog: FaceRecord[], attributes: FaceMatchAttributes, seed: string): FaceRecord[] {
  return [...catalog]
    .map((face) => ({ face, score: scoreFace(face, attributes), tie: stableHash(`${seed}:${face.id}`) }))
    .sort((a, b) => b.score - a.score || a.tie - b.tie)
    .map((row) => row.face);
}

function pickDiverseFaces(
  ranked: FaceRecord[],
  count: number,
  attributes: FaceMatchAttributes
): FaceRecord[] {
  if (count <= 1) return ranked.slice(0, 1);
  const first = ranked[0];
  if (!first) return [];
  const second =
    ranked.find(
      (face) =>
        face.id !== first.id &&
        (attributes.gender ? face.gender === attributes.gender : face.gender !== first.gender)
    ) ?? ranked.find((face) => face.id !== first.id);
  return second ? [first, second] : [first];
}

export function scoreFace(face: FaceRecord, attributes: FaceMatchAttributes): number {
  let score = 0;
  if (attributes.gender) score += face.gender === attributes.gender ? 8 : -12;
  if (attributes.ageGroup) score += face.ageGroup === attributes.ageGroup ? 10 : ageDistancePenalty(face.ageGroup, attributes.ageGroup);
  if (attributes.ethnicity) score += face.ethnicity === attributes.ethnicity ? 6 : 0;
  if (attributes.religion && attributes.religion !== "none") {
    score += religionScore(face.religion, attributes.religion);
  } else if (face.religion !== "none" && attributes.style !== "religious") {
    score -= 1;
  }
  if (attributes.style) score += face.style === attributes.style ? 7 : 0;
  const faceTags = new Set(face.tags.map((tag) => tag.toLowerCase()));
  for (const tag of attributes.tags) {
    if (faceTags.has(tag.toLowerCase())) score += 2;
  }
  return score;
}

function religionScore(faceReligion: FaceReligion, wanted: FaceReligion): number {
  if (faceReligion === wanted) return 12;
  if (
    (wanted === "jewish_haredi" || wanted === "jewish_orthodox" || wanted === "jewish") &&
    (faceReligion === "jewish_haredi" || faceReligion === "jewish_orthodox" || faceReligion === "jewish")
  ) {
    return 7;
  }
  if (
    (wanted === "christian" || wanted === "christian_orthodox") &&
    (faceReligion === "christian" || faceReligion === "christian_orthodox")
  ) {
    return 7;
  }
  if (wanted === "sikh" && faceReligion === "sikh") return 12;
  return faceReligion === "none" ? -2 : -6;
}

function ageDistancePenalty(actual: FaceAgeGroup, wanted: FaceAgeGroup): number {
  const order: FaceAgeGroup[] = ["child", "young_adult", "adult", "elderly"];
  const delta = Math.abs(order.indexOf(actual) - order.indexOf(wanted));
  return delta === 1 ? -3 : -9;
}

function faceGenderFromCreative(creative?: CreativeOptions): FaceGender | undefined {
  if (creative?.voiceGender === "male" || creative?.voiceGender === "female") return creative.voiceGender;
  return undefined;
}

function faceAgeFromCreative(creative?: CreativeOptions): FaceAgeGroup | undefined {
  const raw = String(creative?.ageGroup ?? "").trim();
  if (!raw) return undefined;
  if (/ילד|child|kid|baby|toddler/i.test(raw)) return "child";
  if (/צעיר|young/i.test(raw)) return "young_adult";
  if (/קשיש|elderly|senior|זקן|סבתא|סבא/i.test(raw)) return "elderly";
  if (/מבוגר|adult/i.test(raw)) return "adult";
  return undefined;
}

function religionFromCharacterType(characterType?: string): FaceReligion | undefined {
  const value = String(characterType ?? "");
  if (value === "חרדי") return "jewish_haredi";
  if (value === "נזיר") return "christian";
  return undefined;
}

function styleFromCharacterType(characterType?: string): FaceStyle | undefined {
  const value = String(characterType ?? "");
  if (value === "חרדי" || value === "נזיר") return "religious";
  if (value === "היפי" || value === "דיג'יי") return "quirky";
  if (value === "רופא" || value === "מומחה" || value === "בעל עסק" || value === "עובד") return "professional";
  if (PERSON_CHARACTER_TYPES.has(value)) return "everyday";
  return undefined;
}

function inferGenderFromText(blob: string): FaceGender | undefined {
  const female = FEMALE_RE.test(blob);
  const male = MALE_RE.test(blob);
  if (female && !male) return "female";
  if (male && !female) return "male";
  return undefined;
}

function inferAgeFromText(blob: string): FaceAgeGroup | undefined {
  if (CHILD_RE.test(blob)) return "child";
  if (ELDERLY_RE.test(blob)) return "elderly";
  if (YOUNG_RE.test(blob)) return "young_adult";
  return undefined;
}

function inferEthnicityFromText(blob: string): FaceEthnicity | undefined {
  if (/\bblack\b|african|שחור|שחורה|אתיופ/i.test(blob)) return "black";
  if (/\bwhite\b|caucasian|לבן|לבנה|אשכנז/i.test(blob)) return "white";
  if (/מזרח.?אסי|סיני|יפני|קוריאנ|chinese|japanese|korean|east asian/i.test(blob)) return "east_asian";
  if (SOUTH_ASIAN_HE_RE.test(blob) || /\bindian\b|south asian/i.test(blob)) return "south_asian";
  if (/מזרח.?תיכונ|ערבי|middle eastern|arab/i.test(blob)) return "middle_eastern";
  if (/hispanic|latino|latina|לטינ/i.test(blob)) return "hispanic";
  return undefined;
}

function inferReligionFromText(blob: string): FaceReligion | undefined {
  if (/חרד|haredi|ultra.?orthodox|שטריימל|black hat.*jewish/i.test(blob)) return "jewish_haredi";
  if (/אורתודוכס.?יהוד|orthodox jewish|כיפה|kippah|yarmulke/i.test(blob)) return "jewish_orthodox";
  if (/בית כנסת|synagogue|רב\b|jewish|שבת/i.test(blob) || JEWISH_HE_RE.test(blob)) return "jewish";
  if (/מסגד|mosque|muslim|islam|מוסלמ|חיג.?אב|hijab|imam|רמדאן/i.test(blob)) return "muslim";
  if (/נזיר|monk|nun|כומר|priest|church|כנסי|christian|נוצר/i.test(blob)) return "christian";
  if (/sikh|סיקי|טורבן|\bturban\b/i.test(blob)) return "sikh";
  if (/hindu|הינדו|מקדש הודי/i.test(blob)) return "hindu";
  if (/buddh|בודה/i.test(blob)) return "buddhist";
  return undefined;
}

function inferStyleFromText(blob: string): FaceStyle | undefined {
  if (/quirky|מוזר|מצחיק|הומור|קומי|silly|funny|weird|eccentric/i.test(blob)) return "quirky";
  if (/רופא|doctor|clinic|משרד|office|professional|עסקי|חליפה/i.test(blob)) return "professional";
  if (/מסורת|traditional|עממי/i.test(blob)) return "traditional";
  return undefined;
}

function contentBlob(input: FacesBankSelectInput): string {
  return [
    input.title,
    input.sourceText,
    input.instructions,
    input.summary,
    input.visualDirection,
    input.targetAudience,
    input.creative?.characterType,
    input.creative?.ageGroup,
    input.creative?.targetAudience,
    input.creative?.communicationStyle,
    input.creative?.filmTemplate
  ]
    .filter(Boolean)
    .join("\n");
}

function stableHash(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const STRONG_PERSON_RE =
  /סבתא|סבא|grandmother|grandfather|grandma|grandpa|ילד|ילדה|תינוק|child|kid|baby|toddler|אישה|אשה|גבר|בחור|בחורה|woman|women|\bman\b|\bmen\b|presenter|מגיש|קריינ|testimonial|עדות|משפחה|family|זוג|couple|הורה|parent|אמא|אבא|mother|father|רב\b|חרד|נזיר|כומר|imam|doctor|רופא|מורה|teacher|student|תלמיד|influencer|משפיען|talking head|lip.?sync/i;

const PERSON_RE =
  /סבתא|סבא|grandmother|grandfather|grandma|grandpa|ילד|ילדה|תינוק|child|kid|baby|toddler|אישה|אשה|גבר|בחור|בחורה|woman|women|\bman\b|\bmen\b|presenter|מגיש|קריינ|לקוח|customer|testimonial|עדות|משפחה|family|זוג|couple|הורה|parent|אמא|אבא|mother|father|רב\b|חרד|נזיר|כומר|imam|doctor|רופא|מורה|teacher|student|תלמיד|influencer|משפיען|דמות|character|talking head|lip.?sync|פנים|\bface\b/i;

const NO_PERSON_RE =
  /ללא דמות|no (?:person|people|character|face)|product only|מוצר בלבד|בלי אנשים|without people|packshot|flat.?lay|מוצר על רקע/i;

const TWO_PERSON_RE = /זוג|couple|שני אנשים|two people|dialogue|שיחה בין|משפחה|family|צוות|team/i;

const CHILD_RE = /ילד|ילדה|תינוק|פעוט|child|kid|kids|baby|toddler|גן ילדים|בית ספר יסודי/i;
const ELDERLY_RE = /סבתא|סבא|קשיש|זקן|זקנה|elderly|senior|grandma|grandpa|grandmother|grandfather|פנסיונר/i;
const YOUNG_RE = /צעיר|צעירה|סטודנט|young adult|college|teen/i;
const FEMALE_RE = /סבתא|אישה|אשה|בחורה|ילדה|אמא|נקבה|\bwoman\b|\bwomen\b|\blady\b|\bgirl\b|grandma|grandmother|mother|female/i;
const MALE_RE = /סבא|גבר|בחור|ילד(?!ה)|אבא|זכר|\bman\b|\bmen\b|\bguy\b|\bboy\b|grandpa|grandfather|father|\bmale\b/i;

/** Hebrew letters are not `\w`, so `\b` cannot separate יהודי from הודי. */
const HEBREW_LETTER = "\\u0590-\\u05FF";
const JEWISH_HE_RE = new RegExp(`(?:^|[^${HEBREW_LETTER}])יהודי(?:ה|ם|ת|ות)?(?=$|[^${HEBREW_LETTER}])`);
const SOUTH_ASIAN_HE_RE = new RegExp(`(?:^|[^${HEBREW_LETTER}])הודי(?:ה|ם|ות)?(?=$|[^${HEBREW_LETTER}])`);
