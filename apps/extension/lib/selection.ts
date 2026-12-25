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
  /** Set instead of a text when the student clicked the button on a PDF. */
  pdf?: { url: string; name: string };
  /** The page shows a PDF from another site, which the browser does not let the extension read there. */
  elsewhere?: boolean;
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

const empty = (): Selection => ({ text: "", cut: false, title: "", url: "", intent: null, id: crypto.randomUUID() });

/** A PDF the student may want to send. Only its address is kept, the file is read when they press Send. */
export function savePdf(windowId: number, url: string) {
  const key = selectionKey(windowId);
  // Other addresses only work inside their own tab, and can hold the whole file.
  const address = /^(https?|file):/.test(url) ? url : "blob:";
  const selection: Selection = { ...empty(), pdf: { url: address, name: pdfName(address) } };
  return navigator.locks.request(key, () => browser.storage.session.set({ [key]: selection }));
}

/** Adds a note to what the panel shows, which stays as it is. There may be an unsaved flashcard in it. */
export function notePdfElsewhere(windowId: number) {
  const key = selectionKey(windowId);
  return navigator.locks.request(key, async () => {
    const current = (await browser.storage.session.get(key))[key] as Selection | undefined;
    await browser.storage.session.set({ [key]: { ...(current ?? empty()), elsewhere: true } });
  });
}

/** The file name in an address, such as "Week 3.pdf" from "https://example.com/files/Week%203.pdf?download=1". */
export function pdfName(url: string) {
  let name = new URL(url).pathname.split("/").pop() ?? "";
  try {
    name = decodeURIComponent(name);
  } catch {
    // Some sites have a bare % in their file names.
  }
  name = name.replace(/\.pdf$/i, "").trim();
  return `${clip(name || "Untitled", 190)}.pdf`;
}

export function clearSelectionIntent(key: string, id: string) {
  return navigator.locks.request(key, async () => {
    const current = (await browser.storage.session.get(key))[key] as Selection | undefined;
    if (current?.id === id) {
      await browser.storage.session.set({ [key]: { ...current, intent: null } });
    }
  });
}
