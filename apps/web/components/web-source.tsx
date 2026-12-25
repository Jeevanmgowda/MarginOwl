/** The web page a flashcard was made from. The API only accepts http and https addresses. */
export const WebSource = ({ url, title }: { url: string; title: string }) => (
  <a href={url} target="_blank" rel="noopener noreferrer" className="break-words text-accent underline underline-offset-4">
    {title}
    <span className="sr-only"> (opens a new tab)</span>
  </a>
);
