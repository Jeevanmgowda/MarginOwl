import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api, unwrap } from "./api";
import { documentFile, loadPlan, orSaved, savedDocuments } from "./offline";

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
    queryFn: () => orSaved(id, "resource", () => unwrap(api.GET("/api/v1/resources/{resource_id}", { params: { path: { resource_id: id } } }))),
    refetchInterval: (query) => (query.state.data && isPending(query.state.data.status) ? 1500 : false),
  });

export const marksQuery = (id: string) =>
  queryOptions({
    queryKey: ["marks", id],
    queryFn: () => orSaved(id, "marks", () => unwrap(api.GET("/api/v1/resources/{resource_id}/marks", { params: { path: { resource_id: id } } }))),
  });

export const fileQuery = (id: string) =>
  queryOptions({
    queryKey: ["file", id],
    queryFn: ({ signal }) => documentFile(id, signal),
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
  queryFn: loadPlan,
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

export const passagesQuery = (subject_id: string) =>
  queryOptions({
    queryKey: ["passages", subject_id],
    queryFn: () => unwrap(api.GET("/api/v1/passages", { params: { query: { subject_id } } })),
  });

/** Documents kept on this device for reading offline. */
export const savedDocumentsQuery = queryOptions({ queryKey: ["local", "documents"], queryFn: savedDocuments });

export const papersQuery = queryOptions({ queryKey: ["papers"], queryFn: () => unwrap(api.GET("/api/v1/papers")) });

export const weekQuery = (start: string | null) =>
  queryOptions({
    queryKey: ["week", start],
    queryFn: () => unwrap(api.GET("/api/v1/progress/week", { params: { query: { ...inMyZone().params.query, start } } })),
  });

export const adminQuery = (email: string) =>
  queryOptions({
    queryKey: ["admin", email],
    queryFn: () => unwrap(api.GET("/api/v1/admin/usage", { params: { query: { email } } })),
    placeholderData: keepPreviousData, // the page stays while a search runs
  });
