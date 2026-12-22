/**
 * The lag of the exports of each service: the time from the end of the newest record of an export to its arrival at the
 * sink. A program that holds its records too long, or that sends them again after refusals, has a large lag. The tally
 * is in memory, so it starts empty at each start of the sink, and it costs no read of the store.
 */
import type { Signal } from "./retention.ts";
import type { Rows } from "./store.ts";
import { nanosOf } from "./tables.ts";

/** The most services of the tally. A sender chooses its service name, so the tally needs a bound. */
export const MAX_LAG_SERVICES = 200;

/** The lag of the exports of one service and one signal after the start of the sink */
export interface ExportLagReading {
  readonly service: string;
  readonly signal: Signal;
  /** The lag of the newest export, in milliseconds. A negative lag tells that the clock of the sender is ahead of the sink. */
  readonly lastMs: number;
  /** The longest lag, in milliseconds */
  readonly longestMs: number;
}

/** The tally of the lags of the exports */
export interface ExportLag {
  /** This method notes the lag of the rows of one export that arrives at the time `nowMs`. */
  note(rows: Rows, nowMs: number): void;
  /** This method gives the lag of each service and each signal, in the order of their first exports. */
  readings(): ExportLagReading[];
}

/** This function makes an empty tally of the lags of the exports. */
export const exportLag = (): ExportLag => {
  const services = new Map<string, Map<Signal, ExportLagReading>>();
  const noteOf = <Row extends { readonly service: string }>(signal: Signal, rows: readonly Row[] | undefined, endOf: (row: Row) => bigint, nowMs: number): void => {
    const newest = new Map<string, bigint>();
    for (const row of rows ?? []) {
      const end = endOf(row);
      const known = newest.get(row.service);
      if (known === undefined || end > known) newest.set(row.service, end);
    }
    for (const [service, end] of newest) {
      const signals = services.get(service) ?? new Map<Signal, ExportLagReading>();
      if (!services.has(service)) {
        if (services.size >= MAX_LAG_SERVICES) continue;
        services.set(service, signals);
      }
      const lastMs = Number(nanosOf(nowMs) - end) / 1e6;
      signals.set(signal, { service, signal, lastMs, longestMs: Math.max(lastMs, signals.get(signal)?.longestMs ?? lastMs) });
    }
  };
  return {
    note: (rows, nowMs) => {
      noteOf("spans", rows.spans, (row) => row.endNs, nowMs);
      noteOf("logs", rows.logs, (row) => row.timeNs, nowMs);
      noteOf("points", rows.points, (row) => row.timeNs, nowMs);
    },
    readings: () => [...services.values()].flatMap((signals) => [...signals.values()]),
  };
};
