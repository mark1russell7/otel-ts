/**
 * The live tail of the logs view: a poll of the logs route from the newest record, a cap of lines, and pause and
 * resume. It has no React and no browser API, so the tests run it in Node.js with a fake clock.
 */
import { LOG_LIMIT, problemOf, readLogs, type LogRow, type SinkParams, type SinkQuery } from "./model.ts";

/** The time between two polls of the live tail, in milliseconds */
export const TAIL_POLL_MS = 2000;

/** The most records that the live tail keeps. A new record pushes out the oldest record. */
export const TAIL_CAP = 1000;

/** The filters of the live tail */
export interface TailFilter {
  /** Only the records of this service, when it is given */
  readonly service?: string | undefined;
  /** Only the records from this severity number, when it is given */
  readonly severity?: number | undefined;
  /** The most records of one poll. The default is `LOG_LIMIT`. */
  readonly limit?: number | undefined;
}

/**
 * This function gives the parameters of one poll of the logs route. The poll has no end time, so a record with a
 * time a little in the future also comes. The sink starts at `since` and includes it.
 */
export const tailParams = (filter: TailFilter, sinceMs: number): SinkParams => ({
  since: Math.max(0, Math.floor(sinceMs)),
  limit: filter.limit ?? LOG_LIMIT,
  ...(filter.service === undefined || filter.service === "" ? {} : { service: filter.service }),
  ...(filter.severity === undefined ? {} : { severity: filter.severity }),
});

/** This function gives the key of a record: its time, service, trace, span and body. Two equal keys are one record. */
export const tailKey = (row: LogRow): string => JSON.stringify([row.timeMs, row.service, row.traceId, row.spanId, row.severity, row.body]);

/** The result of a merge of a poll into the tail */
export interface TailMerge {
  /** The records of the tail, the newest first, at most the cap */
  readonly rows: readonly LogRow[];
  /** The count of the records of the poll that were not in the tail */
  readonly added: number;
}

/**
 * This function puts the new records of a poll at the top of the tail, and keeps at most `cap` records. A poll starts
 * at the millisecond of the newest record, so it gives the records of that millisecond again. The merge drops them.
 */
export const mergeTail = (rows: readonly LogRow[], poll: readonly LogRow[], cap: number): TailMerge => {
  const newest = rows[0]?.timeMs ?? Number.NEGATIVE_INFINITY;
  const boundary = Math.floor(newest);
  const seen = new Set(rows.filter((row) => row.timeMs >= boundary).map(tailKey));
  const fresh = [...poll].filter((row) => !seen.has(tailKey(row))).sort((a, b) => b.timeMs - a.timeMs);
  return { rows: [...fresh, ...rows].slice(0, Math.max(0, Math.floor(cap))), added: fresh.length };
};

/** The state of the live tail */
export interface TailState {
  /** The records, the newest first, at most the cap */
  readonly rows: readonly LogRow[];
  /** True while the tail is paused: no poll runs and the list holds still */
  readonly paused: boolean;
  /** The count of the records that the cap pushed out */
  readonly dropped: number;
  /** The problem of the last poll, or undefined when it worked */
  readonly problem: string | undefined;
}

/** The timer functions that the tail uses. The default is the timers of the global object. */
export interface TailTimers {
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}

/** The inputs of a live tail */
export interface TailOptions {
  readonly query: SinkQuery;
  readonly filter: TailFilter;
  /** The records that the tail starts with, the newest first. The first poll starts at the newest of them. */
  readonly rows?: readonly LogRow[] | undefined;
  /** The time of the first poll when there is no record, in milliseconds since the epoch */
  readonly sinceMs: number;
  /** This function gets each new state */
  readonly onChange: (state: TailState) => void;
  readonly pollMs?: number | undefined;
  readonly cap?: number | undefined;
  readonly timers?: TailTimers | undefined;
  /** True while the page is hidden. A poll that comes due then waits for `shown`. With no function, the page always shows. */
  readonly hidden?: (() => boolean) | undefined;
}

/** A live tail. It polls until `stop`. */
export interface Tail {
  /** This function stops the polls, and keeps the records. A poll that runs gives no change. */
  readonly pause: () => void;
  /** This function starts a poll at once, from the newest record, then each poll interval. */
  readonly resume: () => void;
  /** The page calls this function when it shows again. A poll that the hidden page held runs at once. */
  readonly shown: () => void;
  /** This function stops the tail for all time. */
  readonly stop: () => void;
  /** This function gives the current state. */
  readonly state: () => TailState;
}

const GLOBAL_TIMERS: TailTimers = {
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

/**
 * This function starts a live tail. The first poll runs at once. Each next poll starts one poll interval after the end
 * of the last one, so two polls never overlap. A failed poll keeps the records, shows its problem and tries again.
 * While the page is hidden, no poll starts. The next poll starts at the newest record that the tail has.
 */
export const startTail = (options: TailOptions): Tail => {
  const pollMs = options.pollMs ?? TAIL_POLL_MS;
  const cap = options.cap ?? TAIL_CAP;
  const timers = options.timers ?? GLOBAL_TIMERS;
  const start = (options.rows ?? []).slice(0, cap);
  let state: TailState = { rows: start, paused: false, dropped: (options.rows?.length ?? 0) - start.length, problem: undefined };
  let timer: unknown;
  // Each pause, resume and stop starts a new run. A poll of an older run gives no change.
  let run = 0;
  let stopped = false;
  // True when a poll came due on a hidden page. It runs when the page shows.
  let held = false;

  const set = (next: TailState): void => {
    state = next;
    options.onChange(state);
  };
  const schedule = (from: number): void => {
    timer = timers.setTimeout(() => void poll(from), pollMs);
  };
  const poll = async (from: number): Promise<void> => {
    timer = undefined;
    if (options.hidden?.() === true) {
      held = true;
      return;
    }
    const sinceMs = state.rows[0]?.timeMs ?? options.sinceMs;
    try {
      const answer = readLogs(await options.query("logs", tailParams(options.filter, sinceMs)));
      if (from !== run) return;
      const merged = mergeTail(state.rows, answer, cap);
      const overflow = Math.max(0, state.rows.length + merged.added - merged.rows.length);
      if (merged.added > 0 || state.problem !== undefined) set({ ...state, rows: merged.rows, dropped: state.dropped + overflow, problem: undefined });
    } catch (error: unknown) {
      if (from !== run) return;
      set({ ...state, problem: problemOf(error) });
    }
    schedule(from);
  };
  const halt = (): void => {
    run += 1;
    held = false;
    if (timer !== undefined) timers.clearTimeout(timer);
    timer = undefined;
  };

  void poll(run);
  return {
    pause: () => {
      if (stopped || state.paused) return;
      halt();
      set({ ...state, paused: true });
    },
    resume: () => {
      if (stopped || !state.paused) return;
      halt();
      set({ ...state, paused: false });
      void poll(run);
    },
    shown: () => {
      if (!held || options.hidden?.() === true) return;
      held = false;
      void poll(run);
    },
    stop: () => {
      stopped = true;
      halt();
    },
    state: () => state,
  };
};
