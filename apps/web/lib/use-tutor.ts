import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, errorMessage, sessionFetch, type Citation, type ExplainRequest, type Message } from "./api";
import { conversationQuery } from "./queries";
import { readEvents } from "./sse";

type Conversation = { id: string | null; messages: Message[] };
type Live = { text: string; citations: Citation[] };

/** Conversation state for one document. It lives in the reader, so closing the panel does not stop an answer. */
export function useTutor(resourceId: string) {
  const queryClient = useQueryClient();
  const query = conversationQuery(resourceId);
  const { data, isPending: loading, error: loadError, refetch } = useQuery(query);
  const [live, setLive] = useState<Live | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<ExplainRequest | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const update = useCallback(
    (change: (c: Conversation) => Conversation) =>
      queryClient.setQueryData(query.queryKey, (c) => change(c ?? { id: null, messages: [] })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key only depends on the id
    [queryClient, resourceId],
  );

  const ask = async (request: Omit<ExplainRequest, "resource_id" | "conversation_id">) => {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    const conversation = queryClient.getQueryData(query.queryKey);
    const body = { ...request, resource_id: resourceId, conversation_id: conversation?.id ?? null } as ExplainRequest;
    const question: Message = {
      id: crypto.randomUUID(),
      role: "user",
      content: body.question,
      evidence: "",
      missing_terms: [],
      citations: [],
    };
    setError(null);
    setFailed(null);
    setLive({ text: "", citations: [] });
    update((c) => ({ ...c, messages: [...c.messages, question] }));
    let finished = false;
    try {
      const response = await sessionFetch(
        new Request(new URL("/api/v1/tutor/explain", window.location.origin), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: abort.signal,
        }),
      );
      if (!response.ok || !response.body) {
        throw new ApiError(errorMessage(await response.json().catch(() => null), response.status), response.status);
      }
      for await (const { event, data } of readEvents(response.body)) {
        if (event === "start") {
          const start = data as { conversation_id: string; citations: Citation[] };
          update((c) => ({ ...c, id: start.conversation_id }));
          setLive({ text: "", citations: start.citations });
        } else if (event === "delta") {
          setLive((l) => l && { ...l, text: l.text + (data as string) });
        } else if (event === "done") {
          finished = true;
          update((c) => ({ ...c, messages: [...c.messages, data as Message] }));
        } else if (event === "error") {
          throw new ApiError((data as { message: string }).message, 200);
        }
      }
      if (!finished) throw new ApiError("The answer was interrupted. Try again.", 0);
    } catch (e) {
      if (!abort.signal.aborted) {
        setError(e instanceof ApiError ? e.message : "The connection was lost. Try again.");
        setFailed(body);
        // Retrying adds the question again, so remove this copy.
        update((c) => ({ ...c, messages: c.messages.filter((m) => m !== question) }));
      }
    } finally {
      controller.current = null;
      setLive(null);
    }
  };

  return {
    messages: data?.messages ?? [],
    loading,
    loadError,
    reload: refetch,
    live,
    error,
    failed,
    ask,
    stop: () => controller.current?.abort(),
    startNew: () => {
      controller.current?.abort();
      setError(null);
      update(() => ({ id: null, messages: [] }));
    },
  };
}

export type Tutor = ReturnType<typeof useTutor>;
