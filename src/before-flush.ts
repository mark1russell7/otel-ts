import type { FlushCause } from "./types.js";

export type BeforeFlushListener = (cause: FlushCause) => void;

export interface BeforeFlushListeners {
  /** Adds a listener. @returns A function that removes it */
  add(listener: BeforeFlushListener): () => void;

  /**
   * Calls every listener synchronously, in registration order, with the
   * cause of the flush. A listener that throws does not stop the others. The
   * first error goes to the report function.
   */
  run(cause?: FlushCause): void;
}

/**
 * Functions that run just before telemetry is flushed, so that values they
 * record (e.g. a page's final Web Vitals) go out in that flush. `init()`
 * runs them at the start of `forceFlush()` and `shutdown()`, which is also
 * what its page-hide handlers call. So they don't depend on the order in
 * which `pagehide` listeners run (which differs between browsers).
 *
 * `report` gets the first error of a listener. `init()` emits it as a log
 * record, which goes out in the flush that follows.
 */
export function createBeforeFlushListeners(
  report: (message: string, error: unknown) => void,
): BeforeFlushListeners {
  // Wrapped, so the same function can be added twice and removed once
  const entries = new Set<{ listener: BeforeFlushListener }>();
  let running = false;
  let errorLogged = false;

  return {
    add(listener) {
      const entry = { listener };
      entries.add(entry);
      return () => {
        entries.delete(entry);
      };
    },

    run(cause = {}) {
      // A listener that flushes again must not start another round
      if (running) return;
      running = true;

      try {
        // A snapshot: listeners may add or remove listeners
        for (const { listener } of [...entries]) {
          try {
            listener(cause);
          } catch (error) {
            if (!errorLogged) {
              errorLogged = true;
              report(
                "An onBeforeFlush listener threw. Telemetry is flushed anyway. Later listener errors are not reported.",
                error,
              );
            }
          }
        }
      } finally {
        running = false;
      }
    },
  };
}
