import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";

/** Opens the page and marks the quote there. */
export function SourceLink({
  resourceId,
  title,
  page,
  quote,
}: {
  resourceId: string | null;
  title: string;
  page: number;
  quote: string;
}) {
  const queryClient = useQueryClient();
  return (
    <p className="mt-3 text-sm text-muted">
      Source:{" "}
      {resourceId ? (
        <Link
          href={`/read/${resourceId}?page=${page}`}
          // Handed over in memory, because text from a document does not belong in a URL.
          onClick={() => queryClient.setQueryData(["cited", resourceId, page], quote)}
          className="text-accent underline underline-offset-4"
        >
          {title}, page {page}
        </Link>
      ) : (
        `${title}, page ${page} (document deleted)`
      )}
    </p>
  );
}
