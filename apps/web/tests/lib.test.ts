import { describe, expect, it } from "vitest";
import { fillBlanks, hideBlanks, plainFront } from "../lib/cards";
import { daysUntil, inDays, interval, languageOf } from "../lib/format";
import { escapeHtml, locate, pageText, paint, type Place } from "../lib/highlight";
import { untilTime } from "../lib/reminder";
import { speakable } from "../lib/speech";
import { readEvents } from "../lib/sse";

const items = (...lines: string[]) => lines.map((str) => ({ str }));

/** The words that end up marked. */
function marked(lines: readonly unknown[], place: Place, name = "target") {
  const page = pageText(lines);
  const layers = [{ name, ranges: locate(page, place) }];
  return lines
    .map((item, i) => paint((item as { str?: string }).str ?? "", page.items.get(i) ?? 0, layers))
    .flatMap((html) => [...html.matchAll(/<mark class="\w+">(.*?)<\/mark>/g)].map((m) => m[1]));
}

describe("fill-in-the-blank cards", () => {
  it("hides and fills every blank, and leaves other brackets alone", () => {
    const front = "[[Mutual exclusion]] and (hold and [[ wait ]]) apply to a[0], [P1] and [[ ]]";
    expect(hideBlanks(front)).toBe("[blank](#blank) and (hold and [blank](#blank)) apply to a[0], [P1] and [[ ]]");
    expect(fillBlanks(front)).toBe("**Mutual exclusion** and (hold and **wait**) apply to a[0], [P1] and [[ ]]");
    expect(plainFront({ kind: "cloze", front: "A [[deadlock]] blocks" })).toBe("A deadlock blocks");
    expect(plainFront({ kind: "code", front: "a[[0]]" })).toBe("a[[0]]");
  });
});

describe("highlighting", () => {
  it("finds a quote across lines, ignoring spacing, case and punctuation", () => {
    const page = items("Chapter 7 Deadlocks", "A deadlock is a situ-", "ation in which processes", "are blocked. Next topic.");
    expect(marked(page, { quote: "A deadlock is a situation in which processes are blocked." })).toEqual([
      "A deadlock is a situ-",
      "ation in which processes",
      "are blocked",
    ]);
  });
  it("works when every word is its own item, or an item has no text", () => {
    expect(marked(items("the", "circular", "wait", "the", "end"), { quote: "circular wait" })).toEqual(["circular", "wait"]);
    expect(marked([{ type: "beginMarkedContent" }, { str: "circular wait" }], { quote: "Circular wait" })).toEqual([
      "circular wait",
    ]);
  });
  it("falls back to the opening of the quote", () => {
    const opening = "A deadlock is a situation in which a set of processes are blocked forever";
    expect(marked(items(opening, "Other"), { quote: `${opening} [figure omitted] and more` })).toHaveLength(1);
  });
  it("marks nothing when the quote is not on the page", () => {
    expect(marked(items("Paging divides memory"), { quote: "A deadlock is a situation" })).toEqual([]);
    expect(marked(items("anything"), { quote: "" })).toEqual([]);
  });
  it("keeps a saved highlight on the copy that was selected", () => {
    const page = items("one TCP two", "TCP three");
    expect(paint("one TCP two", 0, [{ name: "saved", ranges: locate(pageText(page), { quote: "TCP", start: 9 }) }])).toBe(
      "one TCP two",
    );
    expect(marked(page, { quote: "TCP", start: 9 })).toEqual(["TCP"]);
    expect(marked(page, { quote: "TCP", start: 4 })).toEqual([]); // wrong place, and too short to guess
  });
  it("marks every search match, but not across words", () => {
    expect(marked(items("Heat the atom. The heater", "adds heat"), { quote: "heat", all: true })).toEqual(["Heat", "heat", "heat"]);
    expect(marked([{ str: "hold and", hasEOL: true }, { str: "wait" }], { quote: "and wait", all: true })).toEqual(["and", "wait"]);
  });
  it("keeps vowel signs with their letters", () => {
    expect(marked(items("ಇದು ಕನ್ನಡ ಪಠ್ಯ"), { quote: "ಕನ್ನಡ", all: true })).toEqual(["ಕನ್ನಡ"]);
    expect(marked(items("यह हिन्दी है"), { quote: "हिन्दी", all: true })).toEqual(["हिन्दी"]);
  });
  it("escapes text inside and outside marks, and prefers the first layer", () => {
    const layers = [
      { name: "target", ranges: [{ start: 1, end: 2 }] },
      { name: "saved", ranges: [{ start: 0, end: 3 }] },
    ];
    expect(paint("a<b&c>d", 0, layers)).toBe(
      '<mark class="saved">a&lt;</mark><mark class="target">b</mark>&amp;<mark class="saved">c</mark>&gt;d',
    );
  });
});

it("escapes HTML from PDF text", () => {
  expect(escapeHtml(`<img src=x onerror="alert('1')">&`)).toBe(
    "&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;",
  );
});

it("parses events split at every byte", async () => {
  const bytes = new TextEncoder().encode('event: delta\ndata: "ಕನ್ನಡ"\n\nevent: done\ndata: {"id":1}\n\n');
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    },
  });
  const events = [];
  for await (const e of readEvents(body)) events.push(e);
  expect(events).toEqual([
    { event: "delta", data: "ಕನ್ನಡ" },
    { event: "done", data: { id: 1 } },
  ]);
});

it("counts days by calendar date, not by hours", () => {
  const lateEvening = new Date(2026, 11, 23, 23, 50);
  expect(daysUntil("2026-12-23", lateEvening)).toBe(0);
  expect(inDays(daysUntil("2026-12-24", lateEvening))).toBe("Tomorrow");
  expect(inDays(daysUntil("2027-01-02", lateEvening))).toBe("In 10 days");
});

it("formats review intervals", () => {
  expect([60, 600, 7200, 86_400, 10 * 86_400, 90 * 86_400].map(interval)).toEqual([
    "1 min",
    "10 min",
    "2 h",
    "1 day",
    "10 days",
    "3 months",
  ]);
});

describe("reading aloud", () => {
  it("leaves out marks, sources and code", () => {
    const text = "## Deadlock\n\nA **deadlock** [P1] blocks. It needs $x$:\n\n1. Hold *and* wait\n- [a link](http://x)\n\n```\ncode\n```\n| a | b |\n|---|---|";
    expect(speakable(text)).toEqual(["Deadlock", "A deadlock blocks.", "It needs x :", "Hold and wait", "a link", "a b"]);
    expect(speakable("ಇದು. यह है। ठीक")).toEqual(["ಇದು.", "यह है।", "ठीक"]);
  });
});

describe("the reminder", () => {
  it("waits for the same time today or tomorrow", () => {
    const now = new Date(2027, 0, 2, 17, 30);
    expect(untilTime("18:00", now)).toBe(30 * 60_000);
    expect(untilTime("17:30", now)).toBe(24 * 3_600_000);
  });
});

it("names the language of a text only when most of it is Kannada or Hindi", () => {
  expect(languageOf("ಡೆಡ್‌ಲಾಕ್ ಎಂದರೆ ಪ್ರಕ್ರಿಯೆಗಳು ನಿಂತಿರುವ ಸ್ಥಿತಿ (deadlock)")).toBe("kn");
  expect(languageOf("गतिरोध में प्रक्रियाएँ रुक जाती हैं")).toBe("hi");
  expect(languageOf("The Kannada word ನೆನಪು means memory")).toBeUndefined();
  expect(languageOf("CPU ೦೧೨೩೪೫೬೭೮೯")).toBeUndefined();
  expect(languageOf("")).toBeUndefined();
});
