import { queryOptions } from "@tanstack/react-query";
import { api, ApiError, errorMessage, sessionFetch, unwrap } from "./api";

export const isPending = (status: string) => status === "queued" || status === "processing";

export const configQuery = queryOptions({
  queryKey: ["config"],
  queryFn: () => unwrap(api.GET("/api/v1/config")),
  staleTime: Infinity,
});

export const meQuery = queryOptions({ queryKey: ["me"], queryFn: () => unwrap(api.GET("/api/v1/me")), staleTime: Infinity });

export const subjectsQuery = queryOptions({
  queryKey: ["subjects"],
  queryFn: () => unwrap(api.GET("/api/v1/subjects")),
});

export const resourcesQuery = queryOptions({
  queryKey: ["resources"],
  queryFn: () => unwrap(api.GET("/api/v1/resources")),
  refetchInterval: (query) => (query.state.data?.some((r) => isPending(r.status)) ? 1500 : false),
});

export const resourceQuery = (id: string) =>
  queryOptions({
    queryKey: ["resources", id],
    queryFn: () => unwrap(api.GET("/api/v1/resources/{resource_id}", { params: { path: { resource_id: id } } })),
    refetchInterval: (query) => (query.state.data && isPending(query.state.data.status) ? 1500 : false),
  });

export const marksQuery = (id: string) =>
  queryOptions({
    queryKey: ["marks", id],
    queryFn: () => unwrap(api.GET("/api/v1/resources/{resource_id}/marks", { params: { path: { resource_id: id } } })),
  });

export const fileQuery = (id: string) =>
  queryOptions({
    queryKey: ["file", id],
    queryFn: async ({ signal }) => {
      const url = new URL(`/api/v1/resources/${id}/file`, window.location.origin);
      const response = await sessionFetch(new Request(url, { signal }));
      if (!response.ok) throw new ApiError(errorMessage(null, response.status), response.status);
      return response.blob();
    },
    staleTime: Infinity,
    gcTime: 0, // up to 25 MB, so it is released as soon as the reader closes
  });

export const conversationQuery = (id: string) =>
  queryOptions({
    queryKey: ["conversation", id],
    queryFn: () =>
      unwrap(api.GET("/api/v1/resources/{resource_id}/conversation", { params: { path: { resource_id: id } } })),
    staleTime: Infinity,
    gcTime: 0,
  });

export const cardsQuery = queryOptions({ queryKey: ["cards"], queryFn: () => unwrap(api.GET("/api/v1/cards")) });

export const decksQuery = queryOptions({ queryKey: ["decks"], queryFn: () => unwrap(api.GET("/api/v1/decks")) });

export const suggestionsQuery = queryOptions({
  queryKey: ["suggestions"],
  queryFn: () => unwrap(api.GET("/api/v1/cards/suggestions")),
});

export const quizzesQuery = queryOptions({ queryKey: ["quizzes"], queryFn: () => unwrap(api.GET("/api/v1/quizzes")) });

export const quizQuery = (id: string) =>
  queryOptions({
    queryKey: ["quizzes", id],
    queryFn: () => unwrap(api.GET("/api/v1/quizzes/{quiz_id}", { params: { path: { quiz_id: id } } })),
  });

export const attemptQuery = (id: string) =>
  queryOptions({
    queryKey: ["attempts", id],
    queryFn: () => unwrap(api.GET("/api/v1/attempts/{attempt_id}", { params: { path: { attempt_id: id } } })),
  });

export const extensionsQuery = queryOptions({
  queryKey: ["extensions"],
  queryFn: () => unwrap(api.GET("/api/v1/me/extensions")),
});

export const usageQuery = queryOptions({ queryKey: ["usage"], queryFn: () => unwrap(api.GET("/api/v1/usage")) });

export const dueQuery = queryOptions({
  queryKey: ["due"],
  queryFn: () => unwrap(api.GET("/api/v1/reviews/due")),
});

export const deckDueQuery = (deck_id: string) =>
  queryOptions({
    queryKey: ["due", deck_id],
    queryFn: () => unwrap(api.GET("/api/v1/reviews/due", { params: { query: { deck_id } } })),
  });

export const masteryQuery = queryOptions({
  queryKey: ["mastery"],
  queryFn: () => unwrap(api.GET("/api/v1/learning/mastery")),
});

export const conceptQuery = (id: string) =>
  queryOptions({
    queryKey: ["mastery", id],
    queryFn: () => unwrap(api.GET("/api/v1/learning/concepts/{concept_id}", { params: { path: { concept_id: id } } })),
  });

export const mixupsQuery = queryOptions({
  queryKey: ["mixups"],
  queryFn: () => unwrap(api.GET("/api/v1/learning/misconceptions")),
});

export const mixupQuery = (id: string) =>
  queryOptions({
    queryKey: ["mixups", id],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/learning/misconceptions/{misconception_id}", { params: { path: { misconception_id: id } } }),
      ),
  });

/** Writes a short quiz that checks one mix-up. */
export const followUp = (id: string) =>
  unwrap(
    api.POST("/api/v1/learning/misconceptions/{misconception_id}/quiz", { params: { path: { misconception_id: id } } }),
  );

/** The server counts days in the student's own time zone. */
const inMyZone = () => ({ params: { query: { tz: Intl.DateTimeFormat().resolvedOptions().timeZone } } });

export const planQuery = queryOptions({
  queryKey: ["plan"],
  queryFn: () => unwrap(api.GET("/api/v1/plan", inMyZone())),
});

export const forecastQuery = queryOptions({
  queryKey: ["forecast"],
  queryFn: () => unwrap(api.GET("/api/v1/reviews/forecast", inMyZone())),
});

export const pastReviewsQuery = (id: string) =>
  queryOptions({
    queryKey: ["past-reviews", id],
    queryFn: () => unwrap(api.GET("/api/v1/cards/{card_id}/reviews", { params: { path: { card_id: id } } })),
  });

export const progressQuery = queryOptions({
  queryKey: ["progress"],
  queryFn: () => unwrap(api.GET("/api/v1/progress", inMyZone())),
});
