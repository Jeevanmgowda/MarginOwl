const compact = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * A place on a page. The server and the browser extract text with different libraries, so positions count only
 * letters and digits. `start` says which copy of a repeated phrase is meant. `all` marks every copy, for search.
 */
export type Place = { quote: string; start?: number; all?: boolean };
export type Span = { start: number; end: number };
type PageText = { text: string; items: Map<number, number>; breaks: Set<number> };

export function pageText(items: readonly unknown[]): PageText {
  const starts = new Map<number, number>();
  const breaks = new Set<number>(); // positions where a space or a line end comes before the letter
  let text = "";
  items.forEach((item, index) => {
    if (!item || typeof item !== "object" || !("str" in item) || typeof item.str !== "string") return;
    starts.set(index, text.length);
    item.str.split(/(\s+)/).forEach((part) => {
      if (/^\s+$/.test(part)) breaks.add(text.length);
      else text += compact(part);
    });
    if ("hasEOL" in item && item.hasEOL) breaks.add(text.length);
  });
  return { text, items: starts, breaks };
}

/** Where a place is on the page. Empty when it cannot be found, so nothing else gets marked instead. */
export function locate(page: PageText, { quote, start, all }: Place): Span[] {
  const target = compact(quote);
  if (!target) return [];
  if (all) {
    const words = pageText([{ str: quote.trim() }]);
    const found: Span[] = [];
    for (let at = page.text.indexOf(target); at >= 0; at = page.text.indexOf(target, at + 1)) {
      // "heat" must not match the end of "the" and the start of "atom".
      const sameSpacing = Array.from(target).every((_, i) => i === 0 || page.breaks.has(at + i) === words.breaks.has(i));
      if (sameSpacing) found.push({ start: at, end: at + target.length });
    }
    return found;
  }
  if (start !== undefined && page.text.startsWith(target, start)) return [{ start, end: start + target.length }];
  if (target.length < 4) return [];
  // The opening of the quote still marks the right place when the rest differs.
  for (const part of [target, target.slice(0, 60)]) {
    const at = page.text.indexOf(part);
    if (at >= 0) return [{ start: at, end: at + part.length }];
  }
  return [];
}

/** One text item as safe HTML. The first layer that covers a letter gives the mark its class. */
export function paint(str: string, offset: number, layers: { name: string; ranges: Span[] }[]): string {
  let html = "";
  let run = "";
  let current = "";
  let end = 0;
  let at = offset;
  const flush = () => {
    if (run) html += current ? `<mark class="${current}">${escapeHtml(run)}</mark>` : escapeHtml(run);
    run = "";
  };
  for (const char of str) {
    const length = compact(char).length;
    let name = "";
    if (length) {
      for (const layer of layers) {
        const range = layer.ranges.find((r) => at < r.end && at + length > r.start);
        if (!range) continue;
        name = layer.name;
        end = range.end;
        break;
      }
    } else if (at < end || /\p{M}/u.test(char)) {
      name = current; // spaces inside a mark, and vowel signs that belong to the letter before them
    }
    if (name !== current) {
      flush();
      current = name;
    }
    run += char;
    at += length;
  }
  flush();
  return html;
}

/** The part of the selection that is on the page. `start` is null when it has no letters or digits to find again. */
export function selectedText(selection: Selection, layer: Element): { text: string; start: number | null } {
  const range = selection.getRangeAt(0).cloneRange();
  // A drag that ends outside the page also picks up buttons and page numbers.
  if (!layer.contains(range.startContainer)) range.setStart(layer, 0);
  if (!layer.contains(range.endContainer)) range.setEnd(layer, layer.childNodes.length);
  const content = range.cloneContents();
  content.querySelectorAll("br").forEach((br) => br.replaceWith(" "));
  const text = content.textContent.replace(/\s+/g, " ").trim();
  const before = document.createRange();
  before.setStart(layer, 0);
  before.setEnd(range.startContainer, range.startOffset);
  return { text, start: compact(text) ? compact(before.toString()).length : null };
}

/**
 * Keeps a drag going over blank paper, where Chrome would otherwise drop the selection. The invisible end marker moves
 * next to the text where the drag is, so blank space counts as "just after" or "just before" that text.
 * PDF.js does the same in its own viewer. react-pdf does not.
 * shortcut: Edge still ignores about 1 drag in 10 that starts on text PDF.js has stretched to fit, replace when react-pdf fixes it.
 */
export function steadySelection(): () => void {
  let previous: Range | null = null;
  const marker = () => document.querySelector<HTMLElement>(".pdf-page .textLayer.selecting .endOfContent");
  // On press, so it is ready when the first movement already leaves the line.
  const onDown = (e: PointerEvent) => {
    const item = (e.target as Element).closest(".pdf-page .textLayer [role=presentation]");
    const end = item?.closest(".textLayer")!.querySelector<HTMLElement>(".endOfContent");
    if (!item || !end) return;
    end.style.userSelect = "text";
    item.after(end);
  };
  const onChange = () => {
    const end = marker();
    const selection = document.getSelection();
    if (!end || !selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const layer = end.closest(".textLayer")!;
    const backwards = !!previous && range.compareBoundaryPoints(Range.END_TO_END, previous) === 0;
    previous = range.cloneRange();
    const container = backwards ? range.startContainer : range.endContainer;
    const element = container instanceof Element ? container : container.parentElement;
    let item = element?.closest(".textLayer [role=presentation]");
    // Ending before the first letter of a line means the drag is still on the line above.
    if (!backwards && range.endOffset === 0) item = item?.previousElementSibling;
    if (!item || !layer.contains(item)) return;
    end.style.userSelect = "text";
    if (backwards) item.before(end);
    else item.after(end);
  };
  const onUp = () => {
    previous = null;
    for (const end of document.querySelectorAll<HTMLElement>(".pdf-page .endOfContent")) {
      end.style.userSelect = "";
      end.closest(".textLayer")!.classList.remove("selecting"); // react-pdf misses a release outside the page
      end.closest(".textLayer")!.append(end);
    }
  };
  document.addEventListener("pointerdown", onDown);
  document.addEventListener("selectionchange", onChange);
  document.addEventListener("pointerup", onUp);
  return () => {
    document.removeEventListener("pointerdown", onDown);
    document.removeEventListener("selectionchange", onChange);
    document.removeEventListener("pointerup", onUp);
  };
}

export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
