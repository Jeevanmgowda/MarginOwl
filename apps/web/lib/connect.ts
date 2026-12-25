/** Holds the extension's request while the student signs in. It stays in this window, so no link can set where to go. */
export const CONNECT_KEY = "connect-extension";

/** Where to go after signing in. */
export function afterSignIn(): string {
  try {
    const request = sessionStorage.getItem(CONNECT_KEY);
    sessionStorage.removeItem(CONNECT_KEY);
    return request?.startsWith("?") ? `/connect-extension${request}` : "/";
  } catch {
    return "/";
  }
}
