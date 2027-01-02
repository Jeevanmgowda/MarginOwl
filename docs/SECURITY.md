# Security

- **Sessions.** Tokens are in HTTP-only, SameSite=Lax cookies, and Secure outside development. JavaScript cannot read them.
- **Browser extension.** It has its own token instead of the website's session. The student agrees on the website, and a one-time code with PKCE becomes the token, which lasts 90 days and can be ended in Settings or in the panel. It opens only the list of subjects, adding cards, passages and PDFs, explaining a selection, and searching the documents for one. A search gives up to five short quotes with their page, never a whole document. A test calls every other route with it. Only known extension ids can ask.
- **What the extension reads.** The text selected when the student clicks it or its menu, with the title and address of that page. It has no access to other sites and runs no code on pages by itself. A PDF is read from its tab, or from a link on the same site, only after the student presses Send, with their own login at that site, and goes only to MarginOwl. To explain a selection, its title and text go to the AI, and the address does not. With embeddings turned on, a search sends the start of the selection to the embedding provider.
- **Signing out** also ends the session at Supabase, so a copied refresh token stops working. An access token that was copied can still work until it runs out, which is an hour by default at Supabase.
- **Development sign-in** needs no password. The API refuses to start with it when `MARGINOWL_ENV` is not `development`, and `pnpm dev` accepts connections from this computer only.
- **Password reset.** The reply is the same whether or not the email has an account. The link is used only when the form is sent, because mail scanners open links. It gives a separate short-lived cookie that can change the password and nothing else. A new password also disconnects every browser extension.
- **Account deletion** needs the email typed in full. It removes the database rows, the files and the Supabase user.
- **Ownership.** Every route looks up data by student id. Another student's id gives 404, the same as one that does not exist. A test calls the routes as a second student.
- **The optional Qdrant index** holds vectors and ids, never text, titles or email addresses. Vectors can still give away something about a text, so treat the server as private: loopback or https only, with a key, and no public address. It decides nothing. Each search names the student and the documents, and PostgreSQL checks every id again before it is used.
- **Uploads.** The content decides the type, not the name. Checked for size, unpacked size, picture size, page count and total storage. Text from Word files and slides is written as plain text and can load nothing. Photos are written anew, which drops the place and time that phones store in them. Tesseract runs as its own program with fixed options and a time limit, and nothing leaves the server. Storage names are generated, not taken from the file name.
- **Anki packages** come from strangers. The unpacked size is limited, the SQLite database is opened in memory and cannot be changed, only real tables are read, reading stops after 20 seconds, and HTML becomes plain text.
- **Voice.** Dictation is done by the browser, and many send the sound to their maker. MarginOwl says so and asks before the first use, and only gets the text. Reading aloud uses voices on the device only.
- **Admins** are listed by account id in `MARGINOWL_ADMIN_IDS`. They see amounts and email addresses, and nothing a student wrote. For everybody else the routes do not exist (404). Changes are logged.
- **Large requests** are refused by their length before anything is read, also without a session: 25 MB for uploads and 2 MB for everything else, each with 1 MB to spare.
- **API documentation.** The page at `/api/v1/docs` loads scripts from another site, so it exists only in development.
- **Request limits.** 600 a minute for each student, and 100 a minute for each address on the routes without a session. They are counted in each API process.
- **Prompt injection.** Document text is sent as evidence with an instruction to ignore commands inside it. The model has no tools. Answers cannot render HTML, images or working outside links, so a hostile document cannot send data out through one.
- **Browser.** A content security policy allows only this origin, and scripts inside a page only with the nonce of that page (`apps/web/proxy.ts`). Styles may still be inline. PDF text is escaped before highlighting.
- **On the device.** IndexedDB holds cards and their pictures, the latest note titles and bodies, the latest plan, downloaded PDFs, marks and reading positions. Signing out or deleting the account on this device clears these copies; ending a session elsewhere clears them once this device observes the ended session (an unrefreshable `401` response), not while disconnected. Unsent ratings and timing metadata stay tied to the original student until sync or account deletion. Removing a download clears its unsent page and bookmark changes. The service worker caches the review and offline page shells, code, fonts and PDF viewer assets. It does not cache API responses. Use a private device for downloads.
- **Secrets.** Read only from `MARGINOWL_` variables on the server.

## Before a public launch

- Malware scanning, which needs a service.
- A sandbox for reading documents. Each one is read in a process of its own that is stopped after 10 minutes, so a crash or a hang costs only that document. Process separation alone does not contain memory exhaustion; see the optional Linux-only memory limit below. But the process still has the database and the keys, so it does not hold back a file that takes control of it. Photos, card pictures and Anki packages are opened in the API itself.
- `MARGINOWL_WORKER_MEMORY_MB` limits the memory for each document on Linux. It is off by default, and has not been tried with large scans.
- Text that a student writes, such as notes with all their versions, does not count towards the storage limit. Only the request limit slows down somebody who fills the database on purpose.
- Request counts in Redis, when more than one API process runs.
- An outside security review. `.github/workflows/audit.yml` checks dependencies every week.
- A test against a real Supabase project. Only simulated replies have been used.
