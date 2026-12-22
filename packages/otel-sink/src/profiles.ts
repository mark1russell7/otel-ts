/**
 * The queries of the profiles: the list of the profiles in a window, the flame graph of their samples, and the spans
 * that ran during the profiles of one function. The list and the graph are one SQLite query each. The paths of the frames hold no home folder: the converter of the export removes it.
 */
import type { DatabaseSync } from "node:sqlite";
import { mergeRanges, overlapOf, type TimeSpan } from "./overlap.ts";
import type { Frame } from "./profile-otlp.ts";
import { readTransaction } from "@mark1russell7/sqlite";
import { windowProblems, type ResourceView, type ScopeView, type SpanView, type Window } from "./query.ts";
import { contextsOf, serviceFilter, serviceParam, sinceNs, SPAN_COLUMNS, spansOf } from "./tables.ts";

/** A profile in a result: the capture, its type of values, and the sum of its samples */
export interface ProfileView {
  /** The id of the profile in the export, as 32 hex digits, or null when the export gave none */
  readonly profileId: string | null;
  readonly service: string;
  /** The start of the capture, in milliseconds since the epoch */
  readonly timeMs: number;
  /** The length of the capture, in milliseconds */
  readonly durationMs: number;
  /** The type of the values, for example `cpu` */
  readonly sampleType: string;
  /** The unit of the values, for example `nanoseconds` */
  readonly sampleUnit: string;
  /** The distance between two samples, or null when the export gave none */
  readonly period: number | null;
  /** The count of the distinct stacks of the profile */
  readonly stacks: number;
  /** The count of the samples */
  readonly count: number;
  /** The sum of the values of the samples, in `sampleUnit`. For a CPU profile, the CPU time. */
  readonly total: number;
  readonly resource: ResourceView | null;
  readonly scope: ScopeView | null;
}

/** The window of a flame graph: the window, and the type and the unit of the values */
export interface FlameWindow extends Window {
  /** The type of the values. The default is `cpu`. */
  readonly type?: string | undefined;
  /** The unit of the values. The default is `nanoseconds`. */
  readonly unit?: string | undefined;
}

/** A node of a flame graph: a function, and the functions that it starts */
export interface FlameNode {
  /** The name of the function. The root of the graph has the name `(all)`. */
  readonly name: string;
  /** The path of the file of the function, with no home folder, or empty when it is not known */
  readonly file: string;
  /** The sum of the values of the samples whose leaf frame is this node */
  readonly self: number;
  /** The sum of the values of the samples whose stack goes through this node */
  readonly total: number;
  /** The functions that this function starts, the largest total first */
  readonly children: readonly FlameNode[];
}

/** A flame graph: the merge of the samples of each profile of a window, by the path of functions from the root */
export interface FlameView {
  readonly sampleType: string;
  readonly sampleUnit: string;
  /** The count of the profiles of the window with the type and the unit */
  readonly profiles: number;
  readonly root: FlameNode;
}

/** The name of the root of a flame graph */
export const FLAME_ROOT = "(all)";

/** The most characters of the type and of the unit of a flame graph */
const MAX_TYPE_LENGTH = 100;

/** This function gives the problems of the window of a flame graph. */
export const flameWindowProblems = (window: FlameWindow): string[] => [
  ...windowProblems(window),
  ...(window.type !== undefined && (window.type === "" || window.type.length > MAX_TYPE_LENGTH) ? [`type must have 1 to ${MAX_TYPE_LENGTH} characters`] : []),
  ...(window.unit !== undefined && (window.unit === "" || window.unit.length > MAX_TYPE_LENGTH) ? [`unit must have 1 to ${MAX_TYPE_LENGTH} characters`] : []),
];

/** This function gives the profiles that start in the window, the newest first. */
export const profiles = (db: DatabaseSync, window: Window): ProfileView[] => {
  const rows = db
    .prepare(
      `SELECT p.profile_id AS profileId, p.service AS service, p.time_ns / 1000000 AS timeMs, p.duration_ns / 1000000.0 AS durationMs,
         p.sample_type AS sampleType, p.sample_unit AS sampleUnit, p.period AS period, p.resource_id AS resourceId, p.scope_id AS scopeId,
         COUNT(s.stack_id) AS stacks, COALESCE(SUM(s.count), 0) AS count, COALESCE(SUM(s.total), 0) AS total
       FROM profiles p LEFT JOIN samples s ON s.profile = p.id
       WHERE p.time_ns >= ?${serviceFilter(window, "p.time_ns")}
       GROUP BY p.id ORDER BY p.time_ns DESC, p.id DESC LIMIT ?`,
    )
    .all(sinceNs(window), ...serviceParam(window), window.limit);
  const contexts = contextsOf(db, rows);
  return rows.map((row) => ({
    profileId: row["profileId"] === null ? null : String(row["profileId"]),
    service: String(row["service"]),
    timeMs: Number(row["timeMs"]),
    durationMs: Number(row["durationMs"]),
    sampleType: String(row["sampleType"]),
    sampleUnit: String(row["sampleUnit"]),
    period: row["period"] === null ? null : Number(row["period"]),
    stacks: Number(row["stacks"]),
    count: Number(row["count"]),
    total: Number(row["total"]),
    resource: contexts.resource(row),
    scope: contexts.scope(row),
  }));
};

/** A node of a flame graph while the merge adds stacks to it */
interface Growing {
  readonly name: string;
  readonly file: string;
  self: number;
  total: number;
  readonly children: Map<string, Growing>;
}

const grow = (name: string, file: string): Growing => ({ name, file, self: 0, total: 0, children: new Map() });

const done = (node: Growing): FlameNode => ({
  name: node.name,
  file: node.file,
  self: node.self,
  total: node.total,
  children: [...node.children.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)).map(done),
});

/**
 * This function gives the flame graph of the samples of the profiles that start in the window. Only the profiles with
 * the type and the unit of the window count. Two frames merge when they have the same name and file and the same path from the root. One
 * SQLite query sums the samples of each stack. A profile with no samples counts in `profiles`.
 */
export const flame = (db: DatabaseSync, window: FlameWindow): FlameView => {
  const sampleType = window.type ?? "cpu";
  const sampleUnit = window.unit ?? "nanoseconds";
  const rows = db
    .prepare(
      `WITH chosen AS (SELECT id FROM profiles WHERE time_ns >= ? AND sample_type = ? AND sample_unit = ?${serviceFilter(window, "time_ns")})
       SELECT st.frames AS frames, SUM(s.total) AS total, (SELECT COUNT(*) FROM chosen) AS profiles
       FROM chosen LEFT JOIN samples s ON s.profile = chosen.id LEFT JOIN stacks st ON st.id = s.stack_id
       GROUP BY s.stack_id`,
    )
    .all(sinceNs(window), sampleType, sampleUnit, ...serviceParam(window));
  const root = grow(FLAME_ROOT, "");
  for (const row of rows) {
    if (row["frames"] === null) continue;
    const total = Number(row["total"]);
    const frames = JSON.parse(String(row["frames"])) as Frame[];
    root.total += total;
    let node = root;
    // The frames of a stack: the leaf frame first. The graph starts at the root, thus the last frame first.
    for (let i = frames.length - 1; i >= 0; i -= 1) {
      const frame = frames[i] as Frame;
      const key = `${frame.name}\u0000${frame.file}`;
      let child = node.children.get(key);
      if (child === undefined) {
        child = grow(frame.name, frame.file);
        node.children.set(key, child);
      }
      child.total += total;
      node = child;
    }
    node.self += total;
  }
  return { sampleType, sampleUnit, profiles: Number(rows[0]?.["profiles"] ?? 0), root: done(root) };
};

/** The query of the spans of a function: the window of the flame graph, and the function */
export interface FlameSpansWindow extends FlameWindow {
  /** The name of the function, as the flame graph gives it */
  readonly name: string;
  /** The file of the function, as the flame graph gives it. With no file, each function with the name counts. */
  readonly file?: string | undefined;
}

/** A span of the list of a function */
export interface FlameSpan extends SpanView {
  /** The time that the span shares with the profiles of the function, in milliseconds */
  readonly overlapMs: number;
}

/**
 * The spans of a function by time window. A sample has no span id. Thus a span in the list ran at the time of a
 * profile with the function, and the list does not tell that the span ran the function.
 */
export interface FlameSpansView {
  readonly name: string;
  /** The file of the query, or null when the query has none */
  readonly file: string | null;
  /** The count of the profiles of the window that have the function */
  readonly profiles: number;
  /** The count of the profiles that the list reads: the newest ones, `MAX_FLAME_PROFILES` at most */
  readonly read: number;
  /** The precision of the list: the length of the longest profile that it reads, in milliseconds */
  readonly windowMs: number;
  /** The spans of the same service that overlap a profile, the longest overlap first */
  readonly spans: readonly FlameSpan[];
}

/** The most profiles that the list of the spans of a function reads */
export const MAX_FLAME_PROFILES = 100;

/** The longest time from the start of a span to the start of a profile that it overlaps, in milliseconds. The list does not find an older span. */
export const FLAME_SPAN_LOOKBACK_MS = 600_000;

/** The most characters of the name and of the file of a function in a query */
const MAX_FUNCTION_LENGTH = 1000;

/** This function gives the problems of the query of the spans of a function. */
export const flameSpansWindowProblems = (window: FlameSpansWindow): string[] => [
  ...flameWindowProblems(window),
  ...(window.name === "" || window.name.length > MAX_FUNCTION_LENGTH ? [`name must have 1 to ${MAX_FUNCTION_LENGTH} characters`] : []),
  ...(window.file !== undefined && window.file.length > MAX_FUNCTION_LENGTH ? [`file must have ${MAX_FUNCTION_LENGTH} characters at most`] : []),
];

/**
 * This function gives the spans of the services of a hot function that ran during its profiles. A profile counts when
 * it starts in the window, has the type and the unit, and has a sample whose stack goes through the function. The list
 * reads the newest `MAX_FLAME_PROFILES` of them, and the spans that start `FLAME_SPAN_LOOKBACK_MS` before a profile at
 * most. The longest overlap is first, then the newest span.
 */
export const flameSpans = (db: DatabaseSync, window: FlameSpansWindow): FlameSpansView =>
  readTransaction(db, () => {
    const hot = db
      .prepare(
        `WITH chosen AS (SELECT id, service, time_ns, duration_ns FROM profiles WHERE time_ns >= ? AND sample_type = ? AND sample_unit = ?${serviceFilter(window, "time_ns")}),
           hot AS (SELECT id FROM stacks WHERE id IN (SELECT s.stack_id FROM chosen JOIN samples s ON s.profile = chosen.id)
             AND EXISTS (SELECT 1 FROM json_each(stacks.frames) f WHERE json_extract(f.value, '$.name') = ?${window.file === undefined ? "" : " AND json_extract(f.value, '$.file') = ?"}))
         SELECT service, time_ns / 1000 AS fromUs, duration_ns / 1000 AS lengthUs, COUNT(*) OVER () AS profiles
         FROM chosen WHERE EXISTS (SELECT 1 FROM samples s WHERE s.profile = chosen.id AND s.stack_id IN (SELECT id FROM hot))
         ORDER BY time_ns DESC LIMIT ?`,
      )
      .all(sinceNs(window), window.type ?? "cpu", window.unit ?? "nanoseconds", ...serviceParam(window), window.name, ...(window.file === undefined ? [] : [window.file]), MAX_FLAME_PROFILES);
    const byService = new Map<string, TimeSpan[]>();
    for (const row of hot) {
      const from = Number(row["fromUs"]);
      const ranges = byService.get(String(row["service"])) ?? [];
      ranges.push({ from, to: from + Number(row["lengthUs"]) });
      byService.set(String(row["service"]), ranges);
    }
    // The span table has an index on the service and the start only. Thus each read has a first start: the look-back.
    const starts = db.prepare("SELECT rowid AS id, start_ns / 1000 AS fromUs, end_ns / 1000 AS toUs FROM spans WHERE service = ? AND start_ns >= ? AND start_ns < ?");
    const found: { readonly id: number; readonly from: number; readonly overlap: number }[] = [];
    for (const [service, ranges] of byService) {
      const merged = mergeRanges(ranges);
      for (const read of mergeRanges(merged.map((range) => ({ from: range.from - FLAME_SPAN_LOOKBACK_MS * 1000, to: range.to }))))
        for (const row of starts.iterate(service, BigInt(read.from) * 1000n, BigInt(read.to) * 1000n)) {
          const from = Number(row["fromUs"]);
          const overlap = overlapOf({ from, to: Number(row["toUs"]) }, merged);
          if (overlap !== undefined) found.push({ id: Number(row["id"]), from, overlap });
        }
    }
    const best = found.sort((a, b) => b.overlap - a.overlap || b.from - a.from || a.id - b.id).slice(0, window.limit);
    const place = new Map(best.map((span, index) => [span.id, index]));
    const rows = db
      .prepare(`SELECT rowid AS id, ${SPAN_COLUMNS} FROM spans WHERE rowid IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(best.map((span) => span.id)))
      .sort((a, b) => (place.get(Number(a["id"])) ?? 0) - (place.get(Number(b["id"])) ?? 0));
    return {
      name: window.name,
      file: window.file ?? null,
      profiles: Number(hot[0]?.["profiles"] ?? 0),
      read: hot.length,
      windowMs: Math.max(0, ...hot.map((row) => Number(row["lengthUs"]))) / 1000,
      spans: spansOf(db, rows).map((span, index) => ({ ...span, overlapMs: (best[index]?.overlap ?? 0) / 1000 })),
    };
  });
