import { keepChoice, readChoice } from "./storage";

const KEY = "marginowl:reminder";
const changed = new Event("marginowl:reminder");

/** The time of day to be reminded on this device, such as "18:00", or nothing. */
export const reminderTime = () => readChoice(KEY);
export function setReminderTime(time: string) {
  keepChoice(KEY, time);
  window.dispatchEvent(changed);
}
export function onReminderChange(listener: () => void) {
  window.addEventListener("marginowl:reminder", listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener("marginowl:reminder", listener);
    window.removeEventListener("storage", listener);
  };
}

/** Milliseconds until the clock shows this time next. */
export function untilTime(time: string, now = new Date()): number {
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  const next = new Date(now);
  next.setHours(hours, minutes, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}
