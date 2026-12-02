/** Per-page SRP state; never delegates to localStorage, sessionStorage or cookies. */
export function createSrpMemoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => { values.clear(); },
  };
}

/** Remove this app client's former SDK cache without reading credential values. */
export function removeLegacySrpStorage(clientId: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(clientId) || typeof window === "undefined") return;
  try {
    const storage = window.localStorage;
    const prefix = `CognitoIdentityServiceProvider.${clientId}.`;
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key?.startsWith(prefix)) storage.removeItem(key);
    }
  } catch {
    // Storage may be unavailable; SRP still uses only the memory adapter.
  }
}
