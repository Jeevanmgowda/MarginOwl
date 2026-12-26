"use client";

import { useParams } from "next/navigation";
import { Suspense } from "react";
import { DocumentReader } from "@/components/reader";
import { Skeleton } from "@/components/ui";

export default function ReadPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <Suspense fallback={<Skeleton label="Opening document" />}>
      <DocumentReader id={id} />
    </Suspense>
  );
}
