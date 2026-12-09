/** Product identity. Domain and display name stay LTR in every locale. */
export const PRODUCT_NAME = "Reelmino";
export const PRODUCT_DOMAIN = "reelmino.com";
export const PRODUCT_URL = "https://reelmino.com";
export const PRODUCT_EMAIL = "info@reelmino.com";

export type ProductLinkOptions = {
  /** Where the link is published: youtube, tiktok, telegram, ... */
  source: string;
  medium?: string;
  campaign?: string;
  content?: string;
};

/** reelmino.com link with consistent UTM tags, so GA4 attributes visits and signups to the channel. */
export function productLink(options: ProductLinkOptions): string {
  const url = new URL(PRODUCT_URL);
  url.searchParams.set("utm_source", options.source);
  url.searchParams.set("utm_medium", options.medium ?? "social");
  url.searchParams.set("utm_campaign", options.campaign ?? "shorts");
  if (options.content) url.searchParams.set("utm_content", options.content);
  return url.toString();
}

/** Adds UTM tags to every bare reelmino.com URL in a text. Links that already carry a query are left alone. */
export function tagProductUrls(text: string, options: ProductLinkOptions): string {
  return text.replace(/https:\/\/(?:www\.)?reelmino\.com\/?(?=[\s)\]"'.,!]|$)/g, () => productLink(options));
}
export const LEGACY_PRODUCT_NAME = "Prompt2Spot";
export const LEGACY_PRODUCT_DOMAIN = "prompt2spot.com";
export const LEGACY_PRODUCT_URL = "https://prompt2spot.com";

export const BRAND_TAGLINE_HE = "הסיפור שלכם. עכשיו בווידאו.";
export const BRAND_TAGLINE_EN = "Your story. Now in motion.";
export const PRODUCT_DESCRIPTION_HE = "סטודיו AI לסרטונים של העסק שלכם";
export const PRODUCT_DESCRIPTION_EN = "An AI video studio for your business";

/** Split "שם עברי (English Name)" so the end card does not reverse mixed bidi. */
export function splitBrandDisplayLines(name: string): string[] {
  const trimmed = name.trim();
  if (!trimmed) return [];
  const split = trimmed.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  const hebrew = split?.[1]?.trim() ?? "";
  const latin = split?.[2]?.trim() ?? "";
  if (hebrew && latin && /[\u0590-\u05FF]/.test(hebrew) && /[A-Za-z]/.test(latin)) {
    return [hebrew, latin];
  }
  return [trimmed];
}

export function displayWebsiteHost(url: string): string {
  return url.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

/** Short spoken CTA — never read a raw URL or a mixed English parenthetical. */
export function brandEndSpokenLine(
  branding: { businessName?: string | null; slogan?: string | null; websiteUrl?: string | null } | null | undefined,
  language?: string | null
): string | undefined {
  if (!branding) return undefined;
  const hebrewName = splitBrandDisplayLines(branding.businessName ?? "")[0] ?? "";
  const slogan = branding.slogan?.trim() ?? "";
  const hasSite = Boolean(displayWebsiteHost(branding.websiteUrl ?? ""));
  const lang = (language ?? "he").toLowerCase();
  const isHe = lang.startsWith("he") || lang.startsWith("iw") || lang.includes("עבר");
  const parts: string[] = [];
  if (hebrewName) parts.push(hebrewName);
  else if (slogan) parts.push(slogan);
  if (hasSite) parts.push(isHe ? "בקרו באתר" : "Visit our website");
  return parts.length ? parts.join(". ") : undefined;
}
