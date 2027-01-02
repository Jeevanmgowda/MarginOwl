"use client";

import { useQuery } from "@tanstack/react-query";
import type { Card } from "@/lib/api";
import { cardPicture } from "@/lib/offline";
import { ErrorNotice, Skeleton } from "./ui";

export const place = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => ({
  left: `${x * 100}%`,
  top: `${y * 100}%`,
  width: `${w * 100}%`,
  height: `${h * 100}%`,
});

/** A picture with its parts covered. Showing the answer uncovers the one part that the card asks about. */
export function CardPicture({ picture, shown }: { picture: NonNullable<Card["picture"]>; shown: boolean }) {
  const { id, width, height, boxes, box } = picture;
  const { data, error, refetch } = useQuery({
    queryKey: ["picture", id],
    queryFn: () => cardPicture(id),
    staleTime: Infinity, // a picture never changes
  });
  if (error) return <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>;
  if (!data) return <Skeleton label="Loading picture" rows={2} />;
  const others = boxes.length - 1;
  return (
    <div className="relative mt-4 w-fit max-w-full">
      {/* eslint-disable-next-line @next/next/no-img-element -- it comes from this device or a private address */}
      <img
        src={data}
        width={width}
        height={height}
        className="h-auto max-h-[60dvh] w-auto max-w-full rounded-md border border-border"
        alt={`Picture with ${shown ? "the part in question uncovered" : "the part in question covered"}${others ? ` and ${others} more covered` : ""}`}
      />
      {boxes.map((b, i) =>
        i === box && shown ? (
          <span key={i} aria-hidden className="absolute outline-3 outline-primary" style={place(b)} />
        ) : (
          <span
            key={i}
            aria-hidden
            style={place(b)}
            className={`absolute grid place-items-center overflow-hidden rounded-xs text-sm font-semibold ${i === box ? "bg-primary text-on-primary" : "border border-strong bg-sunken"}`}
          >
            {i === box && "?"}
          </span>
        ),
      )}
    </div>
  );
}
