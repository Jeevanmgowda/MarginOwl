import { createApi } from "@marginowl/api-client";
import { browser } from "wxt/browser";
import { unwrap } from "@web/lib/api";

declare const __SERVER__: string;
export const SERVER = __SERVER__;

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export const savedToken = async () => (await browser.storage.local.get("token")).token as string | undefined;

/** The website's cookie is never used. The token opens much less, and can be taken back alone. */
export const client = (token?: string) =>
  createApi({ baseUrl: SERVER, credentials: "omit", headers: token ? { Authorization: `Bearer ${token}` } : {} });

/** Opens the website, where the student agrees. The code that comes back only works with the secret kept here. */
export async function connect(): Promise<string> {
  const verifier = random();
  const state = random();
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const query = new URLSearchParams({ extension_id: browser.runtime.id, challenge: base64url(new Uint8Array(hash)), state });
  let back;
  try {
    back = await browser.identity.launchWebAuthFlow({ url: `${SERVER}/connect-extension?${query}`, interactive: true });
  } catch {
    throw new Error("MarginOwl was not connected. Check that it is running, then try again.");
  }
  const result = new URL(back ?? "about:blank").searchParams;
  const code = result.get("code");
  if (!code || result.get("state") !== state) throw new Error("MarginOwl was not connected.");
  const { token } = await unwrap(client().POST("/api/v1/extension/token", { body: { code, verifier } }));
  await browser.storage.local.set({ token });
  return token;
}

export const forget = () => browser.storage.local.remove(["token", "subject"]);
