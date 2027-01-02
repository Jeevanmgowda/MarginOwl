import { useEffect } from "react";

/** The name of the page in the tab. Next.js also reads it aloud after a move to another page. */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · MarginOwl`;
  }, [title]);
}
