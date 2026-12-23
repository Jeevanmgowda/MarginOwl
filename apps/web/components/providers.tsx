"use client";

import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { useState } from "react";
import { ApiError } from "@/lib/api";

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => {
    const queryClient: QueryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status >= 400) },
      },
      // Counts appear on several screens, so any change refreshes them all. Documents and conversations manage
      // their own cache.
      mutationCache: new MutationCache({
        onSuccess: () =>
          void queryClient.invalidateQueries({
            predicate: ({ queryKey }) => !["file", "conversation", "config", "me"].includes(String(queryKey[0])),
          }),
      }),
    });
    return queryClient;
  });
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeProvider>
  );
}
