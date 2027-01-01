/**
 * The live panels of a dashboard: a poll of the sizes of the sink, and the panels that read a signal with new records.
 * The route `stats` costs the sink one row for each signal, so a poll is cheap while no record arrives. The module has
 * no React and no browser API, so the tests run it in Node.js with a fake clock.
 */
import type { Clock } from "@mark1russell7/algebra/clock";
import { recordOf } from "@mark1russell7/optional/read";
import { startDashboardRefresh, type DashboardPanel } from "./dashboard.ts";
import type { TimeRange } from "./model.ts";
import { panelType } from "./panel-types.ts";

/** The time between two reads of the sizes, in milliseconds. It is the poll time of the live tail of the logs. */
export const LIVE_POLL_MS = 2000;

/** The id of the live poll in the third argument of the query function. No panel has it, because a snapshot skips it. */
export const LIVE_CALL = "$live";

/** A signal of the sink with a size of its own */
export type LiveSignal = "spans" | "logs" | "points" | "profiles" | "events";

/** The signals of the sizes, in a fixed order */
export const LIVE_SIGNALS: readonly LiveSignal[] = ["spans", "logs", "points", "profiles", "events"];

/** The size of each signal as one text. Two equal texts are the same size. A signal that the answer does not have is absent. */
export type LiveSizes = Readonly<Partial<Record<LiveSignal, string>>>;

/** The end of the range of the panels of each signal: the time when its last records arrived, in milliseconds since the epoch */
export type LiveArrivals = Readonly<Partial<Record<LiveSignal, number>>>;

/** This function gives the signals that a panel reads. A panel with no data of the sink reads none. */
export const panelSignals = (panel: Pick<DashboardPanel, "type" | "query">): readonly LiveSignal[] => {
  const { data } = panelType(panel.type);
  if (data === "none" || data === "dashboards") return [];
  if (data === "traces") return ["spans"];
  if (data === "flame") return ["profiles"];
  // The rule of an alert can read each signal.
  if (data === "alerts") return LIVE_SIGNALS;
  if (panel.query === undefined) return [];
  // The sink keeps the log records with an event name apart, and LogQL reads the two.
  return panel.query.lang === "promql" ? ["points"] : ["logs", "events"];
};

/** This function reads the size of each signal from an answer of the route `stats`. */
export const readLiveSizes = (answer: unknown): LiveSizes => {
  const sizes = recordOf(answer, "sizes") ?? {};
  return Object.fromEntries(LIVE_SIGNALS.flatMap((signal) => (sizes[signal] === undefined ? [] : [[signal, JSON.stringify(sizes[signal])]])));
};

/**
 * This function gives the signals whose size changed between two reads. With no read before, it gives each signal. The
 * delete of old records also changes a size, and it costs one more read of the panels.
 */
export const changedSignals = (before: LiveSizes | undefined, after: LiveSizes): readonly LiveSignal[] =>
  LIVE_SIGNALS.filter((signal) => after[signal] !== undefined && after[signal] !== before?.[signal]);

/**
 * This function gives the range of a panel in the live mode. The range has the width of the dashboard range, and it
 * ends at the last arrival of a signal of the panel, or of a signal in `more`. A panel with no arrival keeps the range
 * of the dashboard.
 */
export const liveRange = (range: TimeRange, arrivals: LiveArrivals, panel: Pick<DashboardPanel, "type" | "query">, more: readonly LiveSignal[] = []): TimeRange => {
  const ends = [...panelSignals(panel), ...more].flatMap((signal) => arrivals[signal] ?? []);
  if (ends.length === 0) return range;
  const toMs = Math.max(...ends);
  return { fromMs: toMs - (range.toMs - range.fromMs), toMs };
};

/** The inputs of the live mode of a dashboard */
export interface LivePanelsOptions {
  readonly clock: Clock;
  /** This function reads the route `stats` of the sink. */
  readonly read: () => Promise<unknown>;
  /** This function gets the signals with new records. The first read gives each signal of the sink. */
  readonly onArrive: (signals: readonly LiveSignal[]) => void;
  /** This function gets the error of a failed read, and `undefined` after the next good read. */
  readonly onProblem: (error: unknown) => void;
  /** True while a panel loads. A tick in that time reads nothing, so a slow panel does not pile up reads. */
  readonly busy: () => boolean;
  /** True while the page is hidden. The polls stop until `shown`, and a page that starts hidden has no first read before it. */
  readonly hidden: () => boolean;
  /** The time between two reads, in milliseconds. The default is `LIVE_POLL_MS`. */
  readonly everyMs?: number | undefined;
}

/** The live mode of a dashboard, until `stop` */
export interface LivePanels {
  /** The page calls this function when it shows again. A poll that the hidden page missed runs at once. */
  readonly shown: () => void;
  /** This function stops the polls. A read that runs gives no change. */
  readonly stop: () => void;
}

/**
 * This function starts the live mode. The first read of the sizes runs at once, or at `shown` for a hidden page. One read
 * ends before the next one starts. A failed read keeps the last sizes, thus the next good read finds the records that arrived between them.
 */
export const startLivePanels = (options: LivePanelsOptions): LivePanels => {
  let sizes: LiveSizes | undefined;
  let reading = false;
  let failed = false;
  let stopped = false;
  const poll = (): void => {
    reading = true;
    void options
      .read()
      .then(
        (answer) => {
          if (stopped) return;
          const next = readLiveSizes(answer);
          const changed = changedSignals(sizes, next);
          sizes = next;
          if (failed) options.onProblem(undefined);
          failed = false;
          if (changed.length > 0) options.onArrive(changed);
        },
        (error: unknown) => {
          if (stopped) return;
          failed = true;
          options.onProblem(error);
        },
      )
      .finally(() => {
        reading = false;
      });
  };
  const timer = startDashboardRefresh({ everyMs: options.everyMs ?? LIVE_POLL_MS, clock: options.clock, busy: () => reading || options.busy(), hidden: options.hidden, refresh: poll });
  // A hidden page reads nothing. Its first read waits until the page shows.
  let waiting = options.hidden();
  if (!waiting) poll();
  return {
    shown: () => {
      if (waiting && !stopped && !options.hidden()) {
        waiting = false;
        poll();
      }
      // A timer that a hidden page stopped starts again. Its tick reads nothing while the first read runs.
      timer.shown();
    },
    stop: () => {
      stopped = true;
      timer.stop();
    },
  };
};
