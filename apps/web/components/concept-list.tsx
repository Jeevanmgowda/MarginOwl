import Link from "next/link";
import type { Concept } from "@/lib/api";
import { percent, plural } from "@/lib/format";

function Row({ concept: c, needed, subject }: { concept: Concept; needed: number; subject?: string }) {
  return (
    <li className="flex items-baseline justify-between gap-4 py-3">
      <div className="min-w-0">
        <Link
          href={`/progress/concepts/${c.id}`}
          className="inline-block py-1 font-medium break-words underline-offset-4 hover:underline"
        >
          {c.name}
        </Link>
        <p className="text-sm break-words text-muted tabular-nums">
          {subject && `${subject} · `}
          {c.answered ? `${c.correct} of ${plural(c.answered, "answer")} right` : "Not answered yet"}
          {c.delayed_answered > 0 && `, ${c.delayed_correct} of ${c.delayed_answered} after a day or more`}
        </p>
      </div>
      <p className="shrink-0 text-right tabular-nums">
        {c.estimate === null ? (
          <span className="text-sm text-muted">{needed - c.answered} more needed</span>
        ) : (
          <>
            <span className="text-xl font-semibold">{percent(c.estimate)}</span>
            <span className="block text-sm text-muted">
              {percent(c.low!)} to {percent(c.high!)}
            </span>
          </>
        )}
      </p>
    </li>
  );
}

export function ConceptList({
  mastery,
  subjects,
}: {
  mastery: { needed: number; concepts: Concept[] };
  subjects: { subject_id: string; name: string }[];
}) {
  const { concepts, needed } = mastery;
  if (!concepts.length) {
    return (
      <p className="mt-1 text-muted">
        Nothing yet.{" "}
        <Link href="/quizzes" className="text-primary underline underline-offset-4">
          Take a quiz
        </Link>{" "}
        and each answer counts towards the concept it tests.
      </p>
    );
  }
  const known = concepts.filter((c) => c.estimate !== null);
  const early = concepts.filter((c) => c.estimate === null);
  const rows = (list: Concept[]) => (
    <ul className="divide-y divide-border">
      {list.map((c) => (
        <Row
          key={c.id}
          concept={c}
          needed={needed}
          subject={subjects.length > 1 ? subjects.find((s) => s.subject_id === c.subject_id)?.name : undefined}
        />
      ))}
    </ul>
  );
  return (
    <>
      <p className="mt-1 text-muted">
        An estimate of how often you would get a new question right, with its likely range. Lowest first. It needs {needed}{" "}
        answers to different questions, and only your first try at each one counts.
      </p>
      {!!known.length && rows(known)}
      {!!early.length && (
        <details open={!known.length} className="mt-2">
          <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
            {plural(early.length, "concept")} without enough answers yet
          </summary>
          {rows(early)}
        </details>
      )}
    </>
  );
}
