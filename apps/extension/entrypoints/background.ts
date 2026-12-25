import { saveSelection } from "../lib/selection";

export default defineBackground(() => {
  // Neither the token nor the selected text is ever available to a page.
  void browser.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

  browser.runtime.onInstalled.addListener(() => {
    browser.contextMenus.removeAll(() => {
      browser.contextMenus.create({ id: "explain", title: "Explain with MarginOwl", contexts: ["selection"] });
      browser.contextMenus.create({ id: "card", title: "Make a flashcard in MarginOwl", contexts: ["selection"] });
    });
  });

  const latest = new Map<number, number>();
  const next = (windowId: number) => {
    const id = (latest.get(windowId) ?? 0) + 1;
    latest.set(windowId, id);
    return id;
  };

  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab) return;
    next(tab.windowId);
    // The panel has to open before anything is awaited, or the browser no longer counts it as the student's click.
    void browser.sidePanel.open({ windowId: tab.windowId });
    const url = info.pageUrl ?? tab.url;
    void saveSelection(tab.windowId, info.selectionText ?? "", { title: tab.title, url }, info.menuItemId === "card" ? "card" : "explain");
  });

  browser.action.onClicked.addListener((tab) => {
    const generation = next(tab.windowId);
    void browser.sidePanel.open({ windowId: tab.windowId });
    void browser.scripting
      .executeScript({ target: { tabId: tab.id!, allFrames: true }, func: () => String(window.getSelection()) })
      .then((frames) => frames.map((f) => f?.result ?? "").find((t) => t.trim()) ?? "")
      // Browser pages and the built-in PDF viewer cannot be read. There the right-click menu still works.
      .catch(() => "")
      .then((text) => {
        // With nothing selected, the panel keeps what it shows. There may be an unsaved flashcard in it.
        if (text.trim() && latest.get(tab.windowId) === generation) return saveSelection(tab.windowId, text, tab, null);
      });
  });
});
