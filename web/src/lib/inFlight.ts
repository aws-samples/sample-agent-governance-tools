/** Share only overlapping work. Settled values and errors are never cached. */
export function singleFlight<K, V>() {
  const pending = new Map<K, Promise<V>>();
  return (key: K, work: () => Promise<V>): Promise<V> => {
    const existing = pending.get(key);
    if (existing) return existing;
    const result = Promise.resolve().then(work);
    pending.set(key, result);
    const release = () => { if (pending.get(key) === result) pending.delete(key); };
    void result.then(release, release);
    return result;
  };
}

/** A consumer unmount must not cancel another consumer's session check. */
export function waitFor<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void pending.then(
      (value) => { signal.removeEventListener("abort", abort); resolve(value); },
      (error) => { signal.removeEventListener("abort", abort); reject(error); },
    );
  });
}
