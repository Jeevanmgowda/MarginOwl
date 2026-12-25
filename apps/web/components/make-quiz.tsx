"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, unwrap, type Concept, type QuizMade } from "@/lib/api";
import { configQuery, usageQuery } from "@/lib/queries";
import { Button, ErrorNotice } from "./ui";

/** Makes a quiz and opens it. Shows nothing when the server has no AI provider. */
export function MakeQuiz({ request, label, notCovered }: { request: () => Promise<QuizMade>; label: string; notCovered: string }) {
  const router = useRouter();
  const config = useQuery(configQuery);
  const { data: usage } = useQuery(usageQuery);
  const [notice, setNotice] = useState("");
  const make = useMutation({
    mutationFn: request,
    onMutate: () => setNotice(""),
    onSuccess: ({ covered, quiz }) => {
      if (quiz) router.push(`/quizzes/${quiz.id}`);
      else setNotice(covered ? "No new questions came out of this document. You can still take an earlier quiz again." : notCovered);
    },
  });
  if (config.error && !config.data) {
    return <ErrorNotice onRetry={() => void config.refetch()}>{config.error.message}</ErrorNotice>;
  }
  if (!config.data || config.data.ai === "none") return null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" busy={make.isPending} onClick={() => make.mutate()}>
          {make.isPending ? "Writing questions" : label}
        </Button>
        {usage && (
          <span className="text-sm text-muted tabular-nums">
            {make.isPending
              ? "This can take a minute or two."
              : `${Math.max(0, usage.ai_quizzes_limit - usage.ai_quizzes_today)} of ${usage.ai_quizzes_limit} left today`}
          </span>
        )}
      </div>
      {config.data.ai === "demo" && (
        <p className="mt-3 text-sm text-muted">
          Demo mode: these questions only hide words from your document. No AI model is used.
        </p>
      )}
      {make.error && (
        <div className="mt-3">
          <ErrorNotice>{make.error.message}</ErrorNotice>
        </div>
      )}
      <p role="status" className="mt-2 text-sm font-medium">
        {notice}
      </p>
    </>
  );
}


/** A quiz about one concept, written from the document its last question came from. */
export const ConceptQuiz = ({ concept, label }: { concept: Concept; label: string }) => (
  <MakeQuiz
    request={() =>
      unwrap(
        api.POST("/api/v1/quizzes", {
          body: { resource_id: concept.source_resource_id!, scope: "topic", topic: concept.name, count: 5, kind: "multiple_choice" },
        }),
      )
    }
    label={label}
    notCovered="The search found no text for this name. On the Quizzes page you can choose a chapter or page instead."
  />
);
