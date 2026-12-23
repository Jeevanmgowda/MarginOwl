import { describe, expect, it } from "vitest";
import { daysUntil, inDays, interval } from "../lib/format";
import { escapeHtml, matchQuote } from "../lib/highlight";
import { readEvents } from "../lib/sse";

const items = (...lines: string[]) => lines.map((str) => ({ str }));

describe("matchQuote", () => {
  it("finds a quote across lines, ignoring spacing, case and punctuation", () => {
    const page = items("Chapter 7 Deadlocks", "A deadlock is a situ-", "ation in which processes", "are blocked. Next topic.");
    expect([...matchQuote(page, "A deadlock is a situation in which processes are blocked.")]).toEqual([1, 2, 3]);
  });
  it("works when every word is its own item", () => {
    expect([...matchQuote(items("the", "circular", "wait", "the", "end"), "circular wait")]).toEqual([1, 2]);
  });
  it("keeps indexes when marked-content items have no text", () => {
    expect([...matchQuote([{ type: "beginMarkedContent" }, { str: "circular wait" }], "Circular wait")]).toEqual([1]);
  });
  it("falls back to the opening of the quote", () => {
    const opening = "A deadlock is a situation in which a set of processes are blocked forever";
    expect([...matchQuote(items(opening, "Other"), `${opening} [figure omitted] and more`)]).toEqual([0]);
  });
  it("highlights nothing when the quote is not on the page", () => {
    expect(matchQuote(items("Paging divides memory"), "A deadlock is a situation").size).toBe(0);
    expect(matchQuote(items("anything"), "").size).toBe(0);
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
