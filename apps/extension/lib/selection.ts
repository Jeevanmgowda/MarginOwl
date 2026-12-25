import { browser } from "wxt/browser";

export const MAX_TEXT = 4000; // like the API

export type Selection = {
  text: string;
  cut: boolean;
  title: string;
  url: string;
  /** What the student asked for. It is removed once done, so opening the panel again does not repeat it. */
  intent: "explain" | "card" | null;
  id: string;
};

/** Each window has its own panel. Session storage is only in memory, and pages cannot read it. */
export const selectionKey = (windowId: number) => `selection-${windowId}`;

export const clip = (value: string, max: number) => {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join("") : value;
};

export function saveSelection(windowId: number, text: string, page: { title?: string; url?: string }, intent: Selection["intent"]) {
  const key = selectionKey(windowId);
  const chars = Array.from(text.trim());
  const selection: Selection = {
    text: chars.slice(0, MAX_TEXT).join(""),
    cut: chars.length > MAX_TEXT,
    title: clip(page.title ?? "", 300),
    // A card can only link to a web page, and a very long address is not worth cutting into a broken one.
    url: /^https?:\/\//.test(page.url ?? "") && page.url!.length <= 2000 ? page.url! : "",
    intent: chars.length ? intent : null,
    id: crypto.randomUUID(),
  };
  return navigator.locks.request(key, () => browser.storage.session.set({ [key]: selection }));
}

export function clearSelectionIntent(key: string, id: string) {
  return navigator.locks.request(key, async () => {
    const current = (await browser.storage.session.get(key))[key] as Selection | undefined;
    if (current?.id === id) {
      await browser.storage.session.set({ [key]: { ...current, intent: null } });
    }
  });
}
