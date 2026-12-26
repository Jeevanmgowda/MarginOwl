import { notePdfElsewhere, savePdf, saveSelection } from "../lib/selection";

export default defineBackground(() => {
  // Neither the token nor the selected text is ever available to a page.
  void browser.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

  browser.runtime.onInstalled.addListener(() => {
    browser.contextMenus.removeAll(() => {
      browser.contextMenus.create({ id: "explain", title: "Explain with MarginOwl", contexts: ["selection"] });
      browser.contextMenus.create({ id: "card", title: "Make a flashcard in MarginOwl", contexts: ["selection"] });
      // Only links that name a PDF, or the item would show up on every link. Others can be opened and sent from there.
      const targetUrlPatterns = [
        "*://*/*.pdf*",
        "*://*/*.pdF*",
        "*://*/*.pDf*",
        "*://*/*.pDF*",
        "*://*/*.Pdf*",
        "*://*/*.PdF*",
        "*://*/*.PDf*",
        "*://*/*.PDF*",
      ];
      browser.contextMenus.create({ id: "pdf", title: "Send PDF to MarginOwl", contexts: ["link"], targetUrlPatterns });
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
    if (info.menuItemId === "pdf") return void savePdf(tab.windowId, info.linkUrl!);
    const url = info.pageUrl ?? tab.url;
    void saveSelection(tab.windowId, info.selectionText ?? "", { title: tab.title, url }, info.menuItemId === "card" ? "card" : "explain");
  });

  browser.action.onClicked.addListener((tab) => {
    const generation = next(tab.windowId);
    void browser.sidePanel.open({ windowId: tab.windowId });
    void browser.scripting
      .executeScript({
        target: { tabId: tab.id!, allFrames: true },
        func: () => ({
          text: String(window.getSelection()),
          url: location.href,
          isPdf: document.contentType === "application/pdf",
          showsPdf: [...document.querySelectorAll("iframe, embed, object")].some(
            (e) =>
              e.getAttribute("type") === "application/pdf" ||
              /\.pdf($|[?#])/i.test(e.getAttribute("src") ?? e.getAttribute("data") ?? ""),
          ),
        }),
      })
      .then((frames) => frames.flatMap((f) => (f?.result ? [f.result] : [])))
      // Browser pages cannot be read, and files on this computer only with an extra setting.
      .catch(() => [{ text: "", url: tab.url ?? "", isPdf: /^file:.*\.pdf$/i.test(tab.url ?? ""), showsPdf: false }])
      .then((frames) => {
        if (latest.get(tab.windowId) !== generation) return;
        const text = frames.find((f) => f.text.trim())?.text;
        if (text) return saveSelection(tab.windowId, text, tab, null);
        // Course sites often show a PDF inside a page.
        const pdf = frames.find((f) => f.isPdf);
        if (pdf) return savePdf(tab.windowId, pdf.url);
        if (frames.some((f) => f.showsPdf)) return notePdfElsewhere(tab.windowId);
        // With neither, the panel keeps what it shows. There may be an unsaved flashcard in it.
      });
  });
});
