import { createApi, type Schemas } from "@marginowl/api-client";

export type Subject = Schemas["SubjectOut"];
export type Resource = Schemas["ResourceOut"];
export type Card = Schemas["CardOut"];
export type Deck = Schemas["DeckOut"];
export type Suggestion = Schemas["SuggestionOut"];
export type SavedPassage = Schemas["SavedPassageOut"];
export type Quiz = Schemas["QuizOut"];
export type Concept = Schemas["ConceptOut"];
export type Mixup = Schemas["MisconceptionOut"];
export type Plan = Schemas["PlanOut"];
export type PlanDay = Schemas["PlanDayOut"];
export type PlanTask = Schemas["PlanTaskOut"];
export type PlanTopic = Schemas["PlanTopicOut"];
export type Import = Schemas["ImportOut"];
export type QuizDraft = Schemas["DraftOut"];
export type Answer = Schemas["AnswerIn"];
export type QuizMade = Schemas["QuizMadeOut"];
export type Result = Schemas["ResultOut"];
export type Attempt = Schemas["AttemptOut"];
export type DueCard = Schemas["DueCardOut"];
export type Message = Schemas["MessageOut"];
export type Me = Schemas["MeOut"];
export type Profile = Schemas["ProfileIn"];
export type Marks = Schemas["MarksOut"];
export type Highlight = Schemas["HighlightOut"];
export type Citation = Schemas["CitationOut"];
export type ExplainRequest = Schemas["ExplainIn"];
export type AppConfig = Schemas["AppConfigOut"];

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type RefreshResult = { state: "ok" } | { state: "ended" } | { state: "deferred"; response: Response };

let refreshing: Promise<RefreshResult> | null = null;
let renewals = 0;

function refreshSession(): Promise<RefreshResult> {
  // Refresh tokens work once, so parallel requests must share one refresh.
  refreshing ??= fetch("/api/v1/auth/refresh", { method: "POST" })
    .then((r): RefreshResult => {
      if (r.ok) {
        renewals++;
        return { state: "ok" };
      }
      if (r.status === 429) return { state: "deferred", response: r };
      return { state: "ended" };
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

let sessionEnded: (() => Promise<unknown>) | null = null;
export const onSessionEnded = (fn: () => Promise<unknown>) => {
  sessionEnded = fn;
};

/** fetch() that renews an expired session once, then sends the user to sign in. */
export async function sessionFetch(input: Request): Promise<Response> {
  const retry = input.clone();
  const before = renewals;
  const response = await fetch(input);
  if (response.status !== 401 || new URL(input.url).pathname.startsWith("/api/v1/auth/")) return response;
  // Another request may have renewed the session while this one was on its way.
  if (renewals !== before) return fetch(retry);
  const refreshed = await refreshSession();
  if (refreshed.state === "ok") return fetch(retry);
  if (refreshed.state === "deferred") return refreshed.response.clone();
  await sessionEnded?.().catch(() => {});
  if (window.location.pathname !== "/signin") window.location.assign("/signin");
  return response;
}

export const api = createApi({ baseUrl: typeof window === "undefined" ? "" : window.location.origin, fetch: sessionFetch });

export function errorMessage(body: unknown, status: number): string {
  const detail = body && typeof body === "object" && "detail" in body ? body.detail : null;
  if (typeof detail === "string" && detail) return detail;
  // Only the messages written in schemas.py start this way. The rest are for developers.
  const reason = Array.isArray(detail) && String(detail[0]?.msg ?? "").match(/^Value error, (.+)/s)?.[1];
  if (reason) return reason;
  if (status === 422) return "Some of that could not be accepted. Check what you entered and try again.";
  return "MarginOwl could not complete that. Try again in a moment.";
}

/** Turn an openapi-fetch result into data, or throw an error with a message for the user. */
export async function unwrap<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  let result;
  try {
    result = await call;
  } catch {
    throw new ApiError("You appear to be offline. Check your connection and try again.", 0);
  }
  if (!result.response.ok) throw new ApiError(errorMessage(result.error, result.response.status), result.response.status);
  return result.data as T;
}
