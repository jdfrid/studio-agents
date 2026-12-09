import { storageGet, storageRemove, storageSet } from "./brand/storage.js";

/** The one-sentence idea a visitor typed on the landing page before signing up. */
const KEY = "reelmino:pending-brief";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function savePendingBrief(text: string): void {
  const clean = text.trim().slice(0, 1000);
  if (!clean) return;
  storageSet(KEY, JSON.stringify({ text: clean, at: Date.now() }));
}

export function peekPendingBrief(): string | null {
  const raw = storageGet(KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { text?: string; at?: number };
    if (!parsed.text || !parsed.at || Date.now() - parsed.at > MAX_AGE_MS) {
      storageRemove(KEY);
      return null;
    }
    return parsed.text;
  } catch {
    storageRemove(KEY);
    return null;
  }
}

export function takePendingBrief(): string | null {
  const text = peekPendingBrief();
  storageRemove(KEY);
  return text;
}
