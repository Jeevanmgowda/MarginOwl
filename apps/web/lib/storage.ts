/** Small choices that belong to this device. Some browsers refuse storage, and then the choice is only forgotten. */
export function readChoice(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function keepChoice(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Nothing that was typed or studied is lost.
  }
}
