# Security

- **Sessions.** Tokens are in HTTP-only, SameSite=Lax cookies, and Secure outside development. JavaScript cannot read them.
- **Browser extension.** It has its own token instead of the website's session. The student agrees on the website, and a one-time code with PKCE becomes the token, which lasts 90 days and can be ended in Settings or in the panel. It opens only the list of subjects, adding cards, passages and PDFs, explaining a selection, and searching the documents for one. A search gives up to five short quotes with their page, never a whole document. A test calls every other route with it. Only known extension ids can ask.
- **What the extension reads.** The text selected when the student clicks it or its menu, with the title and address of that page. It has no access to other sites and runs no code on pages by itself. A PDF is read from its tab, or from a link on the same site, only after the student presses Send, with their own login at that site, and goes only to MarginOwl. To explain a selection, its title and text go to the AI, and the address does not. With embeddings turned on, a search sends the start of the selection to the embedding provider.
- **Development sign-in** needs no password. The API refuses to start with it when `MARGINOWL_ENV` is not `development`, and `pnpm dev` accepts connections from this computer only.
- **Password reset.** The reply is the same whether or not the email has an account. The link is used only when the form is sent, because mail scanners open links. It gives a separate short-lived cookie that can change the password and nothing else.
- **Account deletion** needs the email typed in full. It removes the database rows, the files and the Supabase user.
- **Ownership.** Every route looks up data by student id. Another student's id gives 404, the same as one that does not exist. A test calls the routes as a second student.
- **The optional Qdrant index** holds vectors and ids, never text, titles or email addresses. Vectors can still give away something about a text, so treat the server as private: loopback or https only, with a key, and no public address. It decides nothing. Each search names the student and the documents, and PostgreSQL checks every id again before it is used.
- **Uploads.** The content decides the type, not the name. Checked for size, unpacked size, picture size, page count and total storage. Text from Word files and slides is written as plain text and can load nothing. Photos are written anew, which drops the place and time that phones store in them. Tesseract runs as its own program with fixed options and a time limit, and nothing leaves the server. Storage names are generated, not taken from the file name.
- **Prompt injection.** Document text is sent as evidence with an instruction to ignore commands inside it. The model has no tools. Answers cannot render HTML, images or working outside links, so a hostile document cannot send data out through one.
- **Browser.** A content security policy allows only this origin. PDF text is escaped before highlighting.
- **On the device.** IndexedDB holds cards, the latest note titles and bodies, the latest plan, downloaded PDFs, marks and reading positions. Signing out or deleting the account on this device clears these copies; ending a session elsewhere clears them once this device observes the ended session (an unrefreshable `401` response), not while disconnected. Unsent ratings and timing metadata stay tied to the original student until sync or account deletion. Removing a download clears its unsent page and bookmark changes. The service worker caches the review and offline page shells, code, fonts and PDF viewer assets. It does not cache API responses. Use a private device for downloads.
- **Secrets.** Read only from `MARGINOWL_` variables on the server.

## Before a public launch

- Request rate limiting. Only AI answers, suggested cards and quizzes are limited today.
- A nonce-based script policy. Next.js inline scripts currently need `'unsafe-inline'`.
- Malware scanning, and extraction in an isolated process with a memory limit.
- A dependency audit in CI, and an outside security review.
- A test against a real Supabase project. Only simulated replies have been used.
