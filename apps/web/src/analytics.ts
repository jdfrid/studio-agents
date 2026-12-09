/**
 * GA4 event helpers. The GA4 tag (stream G-JX95ZGHQ6Z) is loaded in index.html with its own data layer
 * ("gaLayer"), separate from the Tag Manager container, so these events reach the reelmino GA4 property
 * once and never twice. Every call is a no-op when the tag is blocked or missing.
 */
export const GA_MEASUREMENT_ID = "G-JX95ZGHQ6Z";

type GaParams = Record<string, string | number | boolean | undefined>;
type GaWindow = Window & { ga4?: (...args: unknown[]) => void };

export function trackEvent(name: string, params: GaParams = {}): void {
  try {
    const ga4 = (window as GaWindow).ga4;
    if (typeof ga4 !== "function") return;
    const clean: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(params)) if (value !== undefined) clean[key] = value;
    ga4("event", name, clean);
  } catch {
    // analytics must never break the app
  }
}

/** Tie events of one signed-in account together (internal id, never the email). */
export function identifyUser(userId: string | null): void {
  try {
    const ga4 = (window as GaWindow).ga4;
    if (typeof ga4 === "function") ga4("set", { user_id: userId ?? undefined });
  } catch {
    // ignore
  }
}

const NEW_ACCOUNT_WINDOW_MS = 10 * 60 * 1000;

function once(key: string, storage: Storage): boolean {
  try {
    if (storage.getItem(key)) return false;
    storage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}

/**
 * Called whenever the signed-in user becomes known. An account created in the last 10 minutes is a
 * sign_up (once per account and browser); any other session start is a login (once per browser session).
 */
export function trackAuthenticated(user: { id: string; createdAt?: string }, method: "email" | "google" | string): void {
  identifyUser(user.id);
  const created = user.createdAt ? Date.parse(user.createdAt) : NaN;
  const isNew = Number.isFinite(created) && Date.now() - created < NEW_ACCOUNT_WINDOW_MS;
  if (isNew && once(`rm_ga_signup_${user.id}`, localStorage)) {
    trackEvent("sign_up", { method });
    return;
  }
  if (once(`rm_ga_login_${user.id}`, sessionStorage)) trackEvent("login", { method });
}

/** The sign-in method used in this tab, remembered across the Google redirect. */
const METHOD_KEY = "rm_ga_auth_method";
export function rememberAuthMethod(method: "email" | "google"): void {
  try {
    sessionStorage.setItem(METHOD_KEY, method);
  } catch {
    // ignore
  }
}
export function recallAuthMethod(): string {
  try {
    return sessionStorage.getItem(METHOD_KEY) ?? "session";
  } catch {
    return "session";
  }
}

/** First finished request to create a video, once per account and browser. */
export function trackVideoCreated(userId: string | undefined, extra: GaParams = {}): void {
  trackEvent("generate_video", extra);
  if (userId && once(`rm_ga_first_video_${userId}`, localStorage)) trackEvent("first_video_created", extra);
}
