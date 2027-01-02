/** How long a request waits for its answer before the app asks what became of it. */
export const ANSWER_WITHIN_MS = 15_000;

/** What the error says when the limit ran out: the request may still be being done. */
export const NO_ANSWER_IN_TIME = 'No answer in time.';

/**
 * A request with a time limit of its own (the gateway client has none). The limit covers the whole call, the bearer's
 * read with it: a signal that is aborted before the fetch starts keeps the request from leaving at all.
 */
export function withinTime<T>(send: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error(NO_ANSWER_IN_TIME));
    }, ANSWER_WITHIN_MS);
    send(controller.signal).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('Request failed.'));
      },
    );
  });
}
