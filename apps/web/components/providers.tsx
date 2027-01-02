"use client";

import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { useEffect, useState } from "react";
import { ApiError } from "@/lib/api";

export function Providers({ children, nonce }: { children: React.ReactNode; nonce?: string }) {
  const [client] = useState(() => {
    const queryClient: QueryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status >= 400),
          // Without this, everything waits in silence when the device is offline, instead of failing with a message.
          networkMode: "always",
          refetchOnReconnect: true,
          // A page that is already open keeps its content when the connection drops.
          refetchOnWindowFocus: () => navigator.onLine,
          refetchOnMount: () => navigator.onLine,
        },
        mutations: { networkMode: "always" },
      },
      // Counts appear on several screens, so any change refreshes them all. Documents and conversations manage
      // their own cache.
      mutationCache: new MutationCache({
        onSuccess: (_data, _variables, _result, mutation) => {
          if (mutation.meta?.quiet) return;
          void queryClient.invalidateQueries({
            // "sync" saves all cards for offline use. A review does that itself, for its one card.
            predicate: ({ queryKey: [key] }) =>
              !["file", "picture", "conversation", "config", "me"].includes(String(key)) && !(key === "sync" && mutation.meta?.review),
          });
        },
      }),
    });
    return queryClient;
  });
  // Another tab signing out or switching accounts changes marginowl:user; drop cached account data here too.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || (event.key === "marginowl:user" && event.newValue !== event.oldValue)) {
        client.clear();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [client]);
  return (
    <ThemeProvider nonce={nonce} attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeProvider>
  );
}
