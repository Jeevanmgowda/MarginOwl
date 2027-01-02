import { useEffect } from "react";
import { api } from "./api";

const IDLE = 120_000; // a page can take this long to read without touching anything
const SHORTEST = 3; // seconds, or turning pages would count as reading
const PART = 300; // a long visit is sent in parts, so that a crash loses little

/** Counts the seconds that a page is visible while the student is active, and sends them when the page is left. */
export function useReadingTime(resource_id: string, page: number) {
  useEffect(() => {
    let seconds = 0;
    let active = Date.now();
    const touch = () => {
      active = Date.now();
    };
    const send = () => {
      const counted = seconds;
      seconds = 0;
      if (counted < SHORTEST || !navigator.onLine) return; // time read offline is not counted
      void api
        .POST("/api/v1/resources/{resource_id}/reading", {
          params: { path: { resource_id } },
          body: { page, seconds: counted },
          keepalive: true, // lets the request finish when the tab is closing
        })
        .catch(() => undefined);
    };
    const timer = setInterval(() => {
      if (navigator.onLine && document.visibilityState === "visible" && Date.now() - active < IDLE) seconds++;
      if (seconds >= PART) send();
    }, 1000);
    const events = ["pointermove", "pointerdown", "keydown", "wheel", "touchmove"] as const;
    events.forEach((name) => window.addEventListener(name, touch, { passive: true }));
    window.addEventListener("pagehide", send);
    return () => {
      clearInterval(timer);
      events.forEach((name) => window.removeEventListener(name, touch));
      window.removeEventListener("pagehide", send);
      send();
    };
  }, [resource_id, page]);
}
