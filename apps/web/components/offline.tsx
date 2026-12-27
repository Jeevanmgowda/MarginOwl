"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { plural } from "@/lib/format";
import { localCounts, sync, syncDocuments } from "@/lib/offline";

function subscribe(changed: () => void) {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => {
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
  };
}

export const useOnline = () => useSyncExternalStore(subscribe, () => navigator.onLine, () => true);

/** Keeps this device ready for reviewing offline, and says so when the connection is gone. */
export function Offline() {
  const online = useOnline();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data: local } = useQuery({ queryKey: ["local"], queryFn: localCounts });
  const waiting = local?.waiting ?? 0;
  useQuery({
    queryKey: ["sync"],
    queryFn: async () => {
      const sent = await sync();
      await syncDocuments().catch(() => {}); // the copies stay as they are, and the next sync tries again
      // New counts and due dates everywhere, but not this query again.
      if (sent) await queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== "sync" && queryKey[0] !== "file" });
      else await queryClient.invalidateQueries({ queryKey: ["local"] });
      return sent;
    },
    enabled: online,
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnReconnect: "always",
    refetchInterval: waiting ? 30_000 : false,
  });

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV === "production") {
      void navigator.serviceWorker.register(`/sw.js?v=${process.env.NEXT_PUBLIC_BUILD}`).catch(() => {});
    } else {
      // A worker left by a production build on this address would serve old code.
      void navigator.serviceWorker.getRegistrations().then((all) => all.forEach((r) => void r.unregister()));
    }
  }, []);

  return (
    <div role="status">
      {(!online || !!waiting) && (
        <div className="mb-6 rounded-md bg-sunken p-3 text-sm">
          {!online && (
            <p>
              You are offline.{" "}
              {local?.ready ? `${plural(local.ready, "flashcard")} saved on this device can be reviewed now.` : "No saved flashcards are due."}
            </p>
          )}
          {!!waiting && (
            <p>
              {plural(waiting, "review")} {waiting === 1 ? "is" : "are"} saved on this device and will be sent
              {online ? " soon." : " when you are back online."}
            </p>
          )}
          {!online && pathname !== "/offline" && <a href="/offline?notes=1" className="mr-5 inline-flex min-h-11 items-center text-primary underline">Saved notes</a>}
          {!online && pathname !== "/offline" && (
            <a href="/offline?plan=1" className="mr-5 inline-flex min-h-11 items-center text-primary underline underline-offset-4">
              Saved study plan
            </a>
          )}
          {!online && !!local?.documents && pathname !== "/offline" && (
            <a href="/offline" className="mr-5 inline-flex min-h-11 items-center text-primary underline underline-offset-4">
              Read {plural(local.documents, "saved document")}
            </a>
          )}
          {!online && !!local?.ready && !pathname.startsWith("/review") && (
            <a href="/review" className="inline-flex min-h-11 items-center text-primary underline underline-offset-4">
              Review offline
            </a>
          )}
        </div>
      )}
    </div>
  );
}
