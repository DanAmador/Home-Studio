/** As much of an EventSource as keeping one open needs. */
export interface StreamLike {
  readonly readyState: number;
  onopen: ((this: never, ev: Event) => unknown) | (() => void) | null;
  onerror: ((this: never, ev: Event) => unknown) | (() => void) | null;
  close(): void;
}

/** EventSource.CLOSED: the browser won't try this stream again. */
const CLOSED = 2;
const FIRST = 1000;
const LONGEST = 5000;

/** How long to wait before the next try after `attempt` failed ones in a row: 1, 2, 4, then every 5 s. */
export const reconnectDelay = (attempt: number): number => Math.min(FIRST * 2 ** attempt, LONGEST);

/**
 * Keeps a stream open. The browser retries a dropped connection by itself, but a non-200 answer (the dev
 * proxy's 500 while the engine restarts) closes it for good, so then a new one is opened, later after each
 * failure, until one opens. Returns what stops it.
 */
export function keepListening<S extends StreamLike>(open: () => S, setup: (stream: S) => void, live: (on: boolean) => void): () => void {
  let stream: S;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const connect = () => {
    stream = open();
    setup(stream);
    stream.onopen = () => {
      attempt = 0;
    };
    stream.onerror = () => {
      live(false);
      if (stream.readyState !== CLOSED || stopped) return;
      stream.close();
      timer = setTimeout(connect, reconnectDelay(attempt++));
    };
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    stream.close();
  };
}
