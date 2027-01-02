"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Resource } from "@/lib/api";
import { clock, plural } from "@/lib/format";
import { Button, Field } from "./ui";

export function FocusForm({ docs }: { docs: Resource[] }) {
  const router = useRouter();
  return (
    <form
      className="grid max-w-xl gap-5 rounded-r-lg border-l-2 border-rule bg-surface p-4 sm:grid-cols-2 sm:p-6"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        router.push(`/read/${form.get("document")}?focus=${form.get("work")}&rest=${form.get("rest")}`);
      }}
    >
      <p className="text-muted sm:col-span-2">
        Read with a quiet timer and automatic breaks. Reloading the page restarts the timer.
      </p>
      <div className="sm:col-span-2">
        <Field label="Document">
          <select name="document" className="control">
            {docs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Focus minutes" hint="5 to 90 minutes">
        <input name="work" type="number" required min={5} max={90} defaultValue={25} className="control" />
      </Field>
      <Field label="Break minutes" hint="1 to 30 minutes">
        <input name="rest" type="number" required min={1} max={30} defaultValue={5} className="control" />
      </Field>
      <div>
        <Button type="submit" variant="primary" className="w-full sm:w-auto">
          Start
        </Button>
      </div>
    </form>
  );
}

const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, Math.round(value) || low));

/** Focus time and breaks in turn. Worked out from the clock, so a tab in the background stays right. */
export function FocusTimer({ work, rest, onEnd }: { work: number; rest: number; onEnd: () => void }) {
  const focus = within(work, 5, 90) * 60;
  const round = focus + within(rest, 1, 30) * 60;
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const passed = Math.max(0, Math.floor((now - start) / 1000));
  const at = passed % round;
  const rounds = Math.floor(passed / round) + (at >= focus ? 1 : 0);
  const resting = at >= focus;
  return (
    <div className={`flex flex-wrap items-center justify-center gap-x-4 border-b border-border px-3 py-1 text-sm ${resting ? "bg-primary-soft" : "bg-surface"}`}>
      <p role="timer" className="rounded-md bg-background px-3 py-2 font-mono font-medium tabular-nums">
        {resting ? "Break" : "Focus"}: {clock((resting ? round : focus) - at)} left
      </p>
      <p role="status" className="text-muted">
        {resting ? "Time for a break. Look up from the page." : rounds ? `${plural(rounds, "session")} done. Back to reading.` : ""}
      </p>
      <Button variant="ghost" onClick={onEnd}>
        End session
      </Button>
    </div>
  );
}
