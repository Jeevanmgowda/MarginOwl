import { shortDate } from "@/lib/format";

/** One bar for each day, with its number above. The same numbers are there as text for screen readers. */
export function Bars({ days, describe }: { days: { day: string; count: number }[]; describe: (count: number) => string }) {
  const most = Math.max(1, ...days.map((d) => d.count));
  return (
    <ol className="mt-4 flex h-32 items-end gap-1">
      {days.map((d) => (
        <li key={d.day} className="flex h-full flex-1 flex-col justify-end text-center" title={`${shortDate(d.day)}: ${d.count}`}>
          <span className="sr-only">
            {shortDate(d.day)}: {describe(d.count)}
          </span>
          {d.count > 0 && (
            <span aria-hidden className="text-xs text-muted tabular-nums">
              {d.count}
            </span>
          )}
          <span
            aria-hidden
            className={`block rounded-t-sm ${d.count ? "bg-primary" : "bg-border"}`}
            style={{ height: d.count ? `${(d.count / most) * 70}%` : "2px" }}
          />
          <span aria-hidden className="mt-1 text-xs text-muted tabular-nums">
            {Number(d.day.slice(8))}
          </span>
        </li>
      ))}
    </ol>
  );
}
