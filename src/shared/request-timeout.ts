/** Default deadline for a data request, including reads from a busy self-hosted recorder. */
export const DATA_REQUEST_TIMEOUT_MS = 35_000;

/** Bound a request and its body with a timer that is cleared on completion. A caller can cancel earlier. */
export async function withRequestTimeout<T>(request: (signal: AbortSignal) => Promise<T>, given?: AbortSignal, ms = DATA_REQUEST_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const onAbort = (): void => { controller.abort(given?.reason); };
  if (given?.aborted) controller.abort(given.reason);
  else given?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => { controller.abort(new DOMException('The request did not complete in time', 'TimeoutError')); }, ms);
  try {
    return await request(controller.signal);
  } finally {
    clearTimeout(timer);
    given?.removeEventListener('abort', onAbort);
  }
}
