import { unwrap } from "@web/lib/api";
import { client } from "./account";

/**
 * Reads the PDF of the tab where the student clicked the button. The browser allows that only until the tab goes to
 * another site, and sends the student's own cookies, so a file behind a course login works too.
 */
export async function readPdf(url: string): Promise<Blob> {
  const { max_upload_bytes: max } = await unwrap(client().GET("/api/v1/config"));
  const tooLarge = () => new Error(`That file is over the ${Math.floor(max / 1024 ** 2)} MB limit.`);
  let response;
  try {
    response = await fetch(url, { credentials: "include" });
  } catch {
    throw new Error(
      "The PDF cannot be read from here. Open it in its own tab, click the MarginOwl button in the toolbar, and try again. " +
        "If that does not help, download it and add it in your library.",
    );
  }
  if (Number(response.headers.get("Content-Length")) > max) {
    void response.body?.cancel();
    throw tooLarge();
  }
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  if (response.body) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
          await reader.cancel();
          throw tooLarge();
        }
        chunks.push(value);
      }
    } catch (error) {
      if (size > max) throw error;
      throw new Error("The connection was lost while reading the PDF. Try again.");
    }
  }
  const file = new Blob(chunks, { type: "application/pdf" });
  // Some links work once, or give a sign-in page the second time. The API checks the content too.
  if (!response.ok || !(await file.slice(0, 1024).text()).includes("%PDF-")) {
    throw new Error("The site did not give the PDF again. Download it, then add it in your MarginOwl library.");
  }
  return file;
}
