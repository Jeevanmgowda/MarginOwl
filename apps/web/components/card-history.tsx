"use client";

import { useQuery } from "@tanstack/react-query";
import type { Card } from "@/lib/api";
import { plainFront } from "@/lib/cards";
import { dateTime } from "@/lib/format";
import { pastReviewsQuery } from "@/lib/queries";
import { RATINGS } from "@/lib/ratings";
import { Dialog, ErrorNotice, Skeleton } from "./ui";

export function CardHistory({ card, onClose }: { card: Card; onClose: () => void }) {
  const { data, error, refetch } = useQuery(pastReviewsQuery(card.id));
  return (
    <Dialog open onClose={onClose} title="Review history" description={plainFront(card)}>
      {error && <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>}
      {!data && !error && <Skeleton label="Loading reviews" rows={2} />}
      {data?.length === 0 && <p className="text-muted">You have not reviewed this flashcard yet.</p>}
      {!!data?.length && (
        <ol className="divide-y divide-border">
          {data.map((r) => (
            <li key={r.reviewed_at} className="py-2">
              <p>
                <strong className="font-medium">{RATINGS.find((x) => x.value === r.rating)?.label}</strong>
                {r.hint_used && " with a hint"}
              </p>
              <p className="text-sm text-muted">
                {dateTime(r.reviewed_at)}, planned to come back {dateTime(r.due_at)}
              </p>
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}
