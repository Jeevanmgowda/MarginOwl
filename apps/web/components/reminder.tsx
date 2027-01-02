"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { plural } from "@/lib/format";
import { dueQuery } from "@/lib/queries";
import { onReminderChange, reminderTime, setReminderTime, untilTime } from "@/lib/reminder";
import { Button, Field, LinkButton } from "./ui";

const useReminderTime = () => useSyncExternalStore(onReminderChange, reminderTime, () => "");

async function notify(body: string) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const options = { body, tag: "marginowl-reminder", icon: "/icons/192.png" }; // the tag makes several tabs show one
  const worker = await navigator.serviceWorker?.getRegistration();
  if (worker) await worker.showNotification("Time to study", options); // the only way that phones allow
  else new Notification("Time to study", options);
}

/** Says so when the chosen time comes while MarginOwl is open. */
export function Reminder() {
  const time = useReminderTime();
  const { data: due } = useQuery(dueQuery);
  const [shown, setShown] = useState(false);
  const message = due?.total ? `${plural(due.total, "flashcard")} due for review.` : "Open your study plan for today.";
  useEffect(() => {
    if (!time) return;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      timer = setTimeout(() => {
        setShown(true);
        void notify(message).catch(() => undefined); // the notice on the page is there either way
        arm();
      }, untilTime(time));
    };
    arm();
    return () => clearTimeout(timer);
  }, [time, message]);
  return (
    <div role="status">
      {shown && (
        <div className="mb-6 flex flex-wrap items-center gap-3 rounded-md bg-primary-soft p-3 text-sm">
          <p className="min-w-40 flex-1">
            <strong className="font-semibold">Time to study.</strong> {message}
          </p>
          <LinkButton href={due?.total ? "/review" : "/plan"} onClick={() => setShown(false)}>
            {due?.total ? "Start review" : "Open plan"}
          </LinkButton>
          <Button variant="ghost" onClick={() => setShown(false)}>
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}

export function ReminderSettings() {
  const time = useReminderTime();
  const [note, setNote] = useState("");
  return (
    <form
      className="flex max-w-lg flex-wrap items-end gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setReminderTime(String(new FormData(e.currentTarget).get("time")));
        const allowed = "Notification" in window ? await Notification.requestPermission().catch(() => "denied") : "denied";
        setNote(
          allowed === "granted"
            ? "Saved. You will get a notification while MarginOwl is open."
            : "Saved. Notifications are off in this browser, so the reminder appears inside MarginOwl only.",
        );
      }}
    >
      <Field label="Remind me at">
        <input key={time} name="time" type="time" required defaultValue={time || "18:00"} className="control" />
      </Field>
      <Button type="submit">{time ? "Change reminder" : "Turn on"}</Button>
      {time && (
        <Button
          onClick={() => {
            setReminderTime("");
            setNote("The reminder is off.");
          }}
        >
          Turn off
        </Button>
      )}
      <p role="status" className="w-full text-sm empty:hidden">
        {note}
      </p>
    </form>
  );
}
