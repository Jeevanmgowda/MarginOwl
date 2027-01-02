import type { Mixup } from "./api";

/** Here and not next to the list, which would load the formula library on every page that asks. */
export const isOpen = (m: Mixup) => m.status !== "verified" && m.status !== "dismissed";

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Whole days from today to a YYYY-MM-DD date, in the reader's own time zone. */
export function daysUntil(date: string, now = new Date()): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
}

export function inDays(days: number): string {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return days > 0 ? `In ${days} days` : `${plural(-days, "day")} ago`;
}

export function interval(seconds: number): string {
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h`;
  const days = Math.round(seconds / 86_400);
  if (days < 60) return plural(days, "day");
  return days < 730 ? plural(Math.round(days / 30), "month") : plural(Math.round(days / 365), "year");
}

export const fileSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${+(bytes / 1024 / 1024).toFixed(1)} MB`;

export const shortDate = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export const weekday = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

export const weekdayName = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: "long" });

export function greeting(name: string, hour = new Date().getHours()): string {
  return `Good ${hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}, ${name}.`;
}

export const dateTime = (time: string) =>
  new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Minutes and seconds, such as 9:05. */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

export const percent = (share: number) => `${Math.round(share * 100)}%`;

const HINDI_MARKERS = /(?<![\p{L}\p{M}])(?:में|हैं|है|का|की|के|को|से|पर|और|नहीं|था|थी|थे|यह|वह|होता|होती|जाता|जाती|लिए|साथ|क्या|कैसे|क्यों)(?![\p{L}\p{M}])/u;

/** Tells a screen reader how to pronounce a text that is mostly Kannada or Hindi. */
export function languageOf(text: string, hint?: string) {
  const count = (script: RegExp) => text.match(script)?.length ?? 0;
  const [kn, devanagari, letters] = [
    count(/(?=\p{Script=Kannada})[\p{L}\p{M}]/gu),
    count(/(?=\p{Script=Devanagari})[\p{L}\p{M}]/gu),
    count(/[\p{L}\p{M}]/gu),
  ];
  if (Math.max(kn, devanagari) * 2 <= letters) return undefined;
  if (kn > devanagari) return "kn";
  // Devanagari is shared across Hindi, Marathi, Nepali, and Sanskrit, so require a Hindi signal.
  if (hint === "hi" || (!text.includes("ळ") && HINDI_MARKERS.test(text))) return "hi";
  return undefined;
}
