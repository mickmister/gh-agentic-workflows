/** One retained result, including rejection, shared by every teardown owner.
 * Cancellation invokes the same operation; consumers must still await it. */
export function previewTermination(stop: () => Promise<void>, signal: AbortSignal, revoke: () => void = () => {}) {
  let result: Promise<void> | undefined;

  const terminate = () => {
    if (!result) {
      result = Promise.resolve().then(stop);
      revoke();
      void result.catch(() => {});
      signal.removeEventListener('abort', onAbort);
    }

    return result;
  };

  const onAbort = () => { void terminate(); };

  signal.addEventListener('abort', onAbort, { once: true });

  if (signal.aborted) onAbort();

  return terminate;
}
