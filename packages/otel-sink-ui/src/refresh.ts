/**
 * The auto refresh of the page: the intervals of the picker and a timer that calls a function again and again on a clock
 * of `@mark1russell7/algebra/clock`. A test gives a fake clock, so the timing is exact. It has no React and no browser
 * API, so the tests run it in Node.js.
 */
import type { Cancel, Clock } from "@mark1russell7/algebra/clock";

/** An interval of the auto refresh picker */
export interface RefreshInterval {
  /** The id of the interval: `off`, or a count and a unit such as `5s`, `1m`, `1h` or `1d` */
  readonly id: string;
  readonly label: string;
  /** The time between two refreshes, in milliseconds. It is 0 for `off`. */
  readonly ms: number;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** The intervals of the auto refresh picker, as in Grafana: off, and then from 5 s to 1 d */
export const REFRESH_INTERVALS: readonly RefreshInterval[] = [
  { id: "off", label: "Off", ms: 0 },
  { id: "5s", label: "5s", ms: 5 * SECOND },
  { id: "10s", label: "10s", ms: 10 * SECOND },
  { id: "30s", label: "30s", ms: 30 * SECOND },
  { id: "1m", label: "1m", ms: MINUTE },
  { id: "5m", label: "5m", ms: 5 * MINUTE },
  { id: "15m", label: "15m", ms: 15 * MINUTE },
  { id: "30m", label: "30m", ms: 30 * MINUTE },
  { id: "1h", label: "1h", ms: HOUR },
  { id: "2h", label: "2h", ms: 2 * HOUR },
  { id: "1d", label: "1d", ms: 24 * HOUR },
];

/** This function gives the interval of an id, or null for an id that is not in `REFRESH_INTERVALS`. */
export const refreshInterval = (id: string | undefined): RefreshInterval | null => REFRESH_INTERVALS.find((i) => i.id === id) ?? null;

/** This function gives the time between two refreshes of an id, in milliseconds. It is 0 for `off` and for an unknown id. */
export const refreshMs = (id: string | undefined): number => refreshInterval(id)?.ms ?? 0;

/** The options of `startRefresh` */
export interface RefreshOptions {
  /** The clock that times the refreshes. The page gives `realClock`, a test gives `fakeClock`. */
  readonly clock: Pick<Clock, "after">;
  /** The time between two refreshes, in milliseconds. A value that is not above 0 and finite starts nothing. */
  readonly everyMs: number;
  /** This function runs at each refresh. */
  readonly onRefresh: () => void;
  /**
   * This function tells if a refresh is useful now. When it gives false, the refresh is skipped and the timer goes on.
   * The page gives a check of the visibility of the tab. The default is always true.
   */
  readonly active?: (() => boolean) | undefined;
}

/**
 * This function starts a refresh timer and gives the function that stops it. The first refresh comes after `everyMs`.
 * Each next refresh is timed from the end of the one before, so a slow `onRefresh` does not pile up refreshes. A
 * refresh that throws does not stop the timer: the next one still comes.
 */
export const startRefresh = ({ clock, everyMs, onRefresh, active }: RefreshOptions): (() => void) => {
  if (!Number.isFinite(everyMs) || everyMs <= 0) return () => {};
  let stopped = false;
  let cancel: Cancel | undefined;
  const arm = (): void => {
    cancel = clock.after(everyMs, () => {
      if (stopped) return;
      try {
        if (active?.() !== false) onRefresh();
      } finally {
        if (!stopped) arm();
      }
    });
  };
  arm();
  return () => {
    stopped = true;
    cancel?.();
  };
};
