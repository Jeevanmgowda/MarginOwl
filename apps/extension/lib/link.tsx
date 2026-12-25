import type { ComponentProps } from "react";

/** Stands in for Next.js links in the components shared with the website. */
export default function Link(props: ComponentProps<"a">) {
  return <a {...props} />;
}
