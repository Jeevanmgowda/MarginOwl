import Link from "next/link";
import type { Mixup } from "@/lib/api";
import { plural } from "@/lib/format";
import { Markdown } from "./markdown";

export const MIXUP_STATUS: Record<Mixup["status"], string> = {
  suspected: "Possible",
  confirmed: "Repeated",
  practicing: "Improving",
  verified: "Cleared up",
  dismissed: "Dismissed",
};

export const isOpen = (m: Mixup) => m.status !== "verified" && m.status !== "dismissed";

function Rows({ mixups }: { mixups: Mixup[] }) {
  return (
    <ul className="divide-y divide-border">
      {mixups.map((m) => (
        <li key={m.id} className="py-3">
          <div className="flex items-baseline justify-between gap-4">
            <Link
              href={`/progress/mixups/${m.id}`}
              className="inline-block min-w-0 py-1 font-medium break-words underline-offset-4 hover:underline"
            >
              {m.concept}
            </Link>
            <span className="shrink-0 text-sm text-muted">{MIXUP_STATUS[m.status]}</span>
          </div>
          <Markdown>{m.belief}</Markdown>
          <p className="text-sm text-muted tabular-nums">
            Chosen in {plural(m.chosen, "question")}
            {m.passed > 0 && `, ${plural(m.passed, "check")} passed since`}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function MixupList({ mixups }: { mixups: Mixup[] }) {
  const open = mixups.filter(isOpen);
  const closed = mixups.filter((m) => !isOpen(m));
  return (
    <>
      <p className="mt-1 text-muted">
        {open.length
          ? "Your wrong answers fit these ideas. They are guesses until new questions confirm them or clear them up."
          : "Nothing to check now."}
      </p>
      {!!open.length && <Rows mixups={open} />}
      {!!closed.length && (
        <details className="mt-2">
          <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">{closed.length} cleared up or dismissed</summary>
          <Rows mixups={closed} />
        </details>
      )}
    </>
  );
}
