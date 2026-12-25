/**
 * The stitched read of a trace. A junction splits one piece of work into two traces. The trace of the caller has a
 * stub span, and the new trace has a root span. `runInJunction` and `continueJunction` of `@mark1russell7/otel-ts/spans`
 * write it. This module puts the traces together again. It follows the junctions from one trace to each trace under it,
 * and gives the tree of the traces with their spans.
 *
 * The store indexes each link in both directions. Thus a junction that only one side wrote is in the tree too. A plain
 * link of a root span to another trace also reads as a junction, with the shape `link`. The linked span is its caller.
 * A batch and a job of a queue have such links.
 *
 * The access rule is an input, as in the TraceQL query: a reader does not see the spans of the services of `hidden`. A
 * junction to a trace with only such spans is in the answer with the state `closed`, not absent.
 */
import type { DatabaseSync } from "node:sqlite";
import { errorType } from "@mark1russell7/otel-ts/error-kind";
import { ATTR_DB_COLLECTION_NAME, ATTR_DB_OPERATION_NAME, ATTR_DB_QUERY_SUMMARY, ATTR_DB_SYSTEM_NAME, ATTR_ERROR_TYPE, DB_SYSTEM_NAME_VALUE_SQLITE } from "@mark1russell7/otel-ts/semconv";
import { ATTR_JUNCTION_LINK } from "@mark1russell7/otel-ts/spans";
import { readTransaction } from "@mark1russell7/sqlite";
import { SpanKind, SpanStatusCode, trace as traceApi } from "@opentelemetry/api";
import { idOfText, idText, idValue } from "./ids.ts";
import type { SqlPart } from "./logql.ts";
import { MAX_LIMIT, TRACE_ID, type LogView, type SpanView } from "./query.ts";
import { ALL_LOGS, hiddenFilter, jsonPathOf, LOG_COLUMNS, logsOf, SPAN_COLUMNS, spansOf } from "./tables.ts";
import { TRACEQL_MAX_HIDDEN } from "./traceql.ts";

/** The most traces of one stitched answer, with the trace of the query */
export const STITCH_MAX_TRACES = 50;
/** The most junctions between the trace of the query and a trace of the answer */
export const STITCH_MAX_DEPTH = 8;
/** The most spans of one stitched answer. Each trace also has a limit of `MAX_LIMIT` spans. */
export const STITCH_MAX_SPANS = 5000;
/** The most junctions of one stitched answer */
export const STITCH_MAX_JUNCTIONS = 500;

/** The query of a stitched trace */
export interface StitchWindow {
  /** The trace at the top of the tree, as 32 hex digits */
  readonly traceId: string;
  /** The services whose spans the reader does not see. The caller sets them from its access rule. */
  readonly hidden?: readonly string[] | undefined;
}

/** One end of a junction: a span of a trace */
export interface JunctionEnd {
  readonly traceId: string;
  readonly spanId: string;
}

/**
 * What the tree has at the far end of a junction:
 *
 * - `open`: the trace is in the answer.
 * - `repeat`: the trace is in the answer under an earlier junction, or it is above this junction.
 * - `closed`: the store has the trace, but the reader does not see one span of it.
 * - `missing`: the store has no span of the trace. It is not exported yet, not sampled, or past the retention.
 * - `cut`: a limit of the answer stopped the walk before this trace.
 */
export type JunctionState = "open" | "repeat" | "closed" | "missing" | "cut";

/** A junction between two traces */
export interface JunctionView {
  /** The span of the caller: the stub */
  readonly from: JunctionEnd;
  /** The span that continues the work in the other trace: the root */
  readonly to: JunctionEnd;
  /** `junction`: at least one side wrote the attribute `junction.link`. `link`: a plain link of a root span. */
  readonly shape: "junction" | "link";
  /** The side that wrote a link: `forward` from the caller, `back` from the root, or `both` */
  readonly sides: "forward" | "back" | "both";
  readonly state: JunctionState;
}

/** One trace of the tree */
export interface StitchedTrace {
  readonly traceId: string;
  /** The count of the junctions between the trace of the query and this trace: 0 for the trace of the query */
  readonly depth: number;
  /** The spans that the reader sees, in the order of their starts */
  readonly spans: readonly SpanView[];
  /** The log records that the reader sees, in the order of their times. The most is `MAX_LIMIT`. */
  readonly logs: readonly LogView[];
  /** True when the trace has more spans than `spans` */
  readonly truncated: boolean;
}

/** A trace with each trace that continues its work */
export interface StitchedAnswer {
  /** The traces of the tree. The trace of the query is the first, then the traces come by their depth. */
  readonly traces: readonly StitchedTrace[];
  /** The junctions from the traces of the tree, by the depth and the start of their callers */
  readonly junctions: readonly JunctionView[];
  /** The junctions into the trace of the query. The state `open` tells that the store has the trace of the caller. */
  readonly callers: readonly JunctionView[];
  /** True when the answer does not hold each trace, each span and each junction, because of a limit */
  readonly truncated: boolean;
}

/** This function gives the problems of the query of a stitched trace. The receiver answers a query with problems with 400. */
export const stitchWindowProblems = (window: StitchWindow): string[] => {
  const hidden = window.hidden ?? [];
  return [
    ...(TRACE_ID.test(window.traceId) ? [] : ["id must be a trace id of 32 hex digits"]),
    ...(hidden.length > TRACEQL_MAX_HIDDEN || hidden.includes("") ? [`hidden must be at most ${TRACEQL_MAX_HIDDEN} service names, each not empty`] : []),
  ];
};

const LINK_SIDE = `json_extract(l.attributes, '${jsonPathOf(ATTR_JUNCTION_LINK)}')`;

/**
 * This function gives the statement of the junctions of a list of traces, at most `limit` rows. With `callees`, the
 * traces of the list are the callers. With `callers`, they are the traces that continue. Each row is one side of a
 * junction, so a junction with links both ways gives two rows, one after the other. The two indexes of the links find
 * each row. No row joins a trace to itself.
 */
export const junctionQuery = (traceIds: readonly string[], direction: "callees" | "callers", limit: number): SqlPart => {
  const ids = JSON.stringify(traceIds);
  const [forward, back] = direction === "callees" ? ["trace_id", "linked_trace_id"] : ["linked_trace_id", "trace_id"];
  return {
    sql: `SELECT ${["fromTrace", "fromSpan", "toTrace", "toSpan"].map((name) => `${idText(`j.${name}`)} AS ${name}`).join(", ")}, j.side AS side, j.marked AS marked,
         f.service AS fromService, t.service AS toService FROM (
         SELECT l.trace_id AS fromTrace, l.span_id AS fromSpan, l.linked_trace_id AS toTrace, l.linked_span_id AS toSpan, 'forward' AS side, 1 AS marked
         FROM json_each(?) k CROSS JOIN span_links l ON l.${forward} = ${idOfText("k.value")}
         WHERE ${LINK_SIDE} = 'forward' AND l.trace_id <> l.linked_trace_id
         UNION ALL
         SELECT l.linked_trace_id, l.linked_span_id, l.trace_id, l.span_id, 'back', ${LINK_SIDE} IS NOT NULL
         FROM json_each(?) k CROSS JOIN span_links l ON l.${back} = ${idOfText("k.value")} CROSS JOIN spans r ON r.trace_id = l.trace_id AND r.span_id = l.span_id
         WHERE COALESCE(${LINK_SIDE}, 'back') = 'back' AND r.parent_id IS NULL AND l.trace_id <> l.linked_trace_id
       ) j
       LEFT JOIN spans f ON f.trace_id = j.fromTrace AND f.span_id = j.fromSpan
       LEFT JOIN spans t ON t.trace_id = j.toTrace AND t.span_id = j.toSpan
       ORDER BY f.start_ns IS NULL, f.start_ns, j.fromTrace, j.fromSpan, j.toTrace, j.toSpan, j.side LIMIT ?`,
    params: [ids, ids, limit],
  };
};

/** The count of the spans of a trace, and of the spans that the reader sees */
interface TraceFacts {
  readonly spans: number;
  readonly visible: number;
}

const factsOf = (db: DatabaseSync, traceIds: readonly string[], hidden: readonly string[]): Map<string, TraceFacts> =>
  new Map(
    db
      .prepare(
        `SELECT ${idText("s.trace_id")} AS traceId, COUNT(*) AS spans, SUM(s.service NOT IN (SELECT value FROM json_each(?))) AS visible
         FROM json_each(?) k CROSS JOIN spans s ON s.trace_id = ${idOfText("k.value")} GROUP BY s.trace_id`,
      )
      .all(JSON.stringify(hidden), JSON.stringify([...new Set(traceIds)]))
      .map((row) => [String(row["traceId"]), { spans: Number(row["spans"]), visible: Number(row["visible"]) }]),
  );

type Side = Omit<JunctionView, "state">;

/** The junctions of a list of traces, with no state yet, and if the store has more of them than the limit */
interface Sides {
  readonly sides: readonly Side[];
  readonly truncated: boolean;
}

const sidesOf = (db: DatabaseSync, traceIds: readonly string[], direction: "callees" | "callers", hidden: ReadonlySet<string>, max: number): Sides => {
  // Two rows of one junction are neighbours, so twice the limit holds `max` junctions.
  const part = junctionQuery(traceIds, direction, 2 * max + 1);
  const rows = db.prepare(part.sql).all(...part.params);
  const near = direction === "callees" ? "fromService" : "toService";
  const found = new Map<string, Side>();
  for (const row of rows) {
    // The near end is a span of a trace of the reader. A hidden span is not in the store for the reader, with its links.
    if (hidden.has(String(row[near]))) continue;
    const from = { traceId: String(row["fromTrace"]), spanId: String(row["fromSpan"]) };
    const to = { traceId: String(row["toTrace"]), spanId: String(row["toSpan"]) };
    const key = `${from.traceId}/${from.spanId}/${to.traceId}/${to.spanId}`;
    const before = found.get(key);
    const side = row["side"] === "forward" ? "forward" : "back";
    found.set(key, {
      from,
      to,
      shape: before?.shape === "junction" || Number(row["marked"]) === 1 ? "junction" : "link",
      sides: before === undefined || before.sides === side ? side : "both",
    });
  }
  return { sides: [...found.values()].slice(0, max), truncated: rows.length > 2 * max || found.size > max };
};

/**
 * This function drops a forward link to a trace with no spans, when another root has a back link to the same stub. Such
 * a root did not take the planned ids, and its back link joins the two traces.
 */
const withoutPlans = (junctions: readonly JunctionView[]): JunctionView[] => {
  const stub = (junction: JunctionView): string => `${junction.from.traceId}/${junction.from.spanId}`;
  const joined = new Set(junctions.filter((j) => j.shape === "junction" && j.sides === "back" && j.state !== "missing").map(stub));
  return junctions.filter((j) => !(j.state === "missing" && j.sides === "forward" && joined.has(stub(j))));
};

const EMPTY: StitchedAnswer = { traces: [], junctions: [], callers: [], truncated: false };

const run = (db: DatabaseSync, window: StitchWindow): StitchedAnswer => {
  const top = window.traceId.toLowerCase();
  const hidden = window.hidden ?? [];
  const hiddenSet = new Set(hidden);
  const cut = hiddenFilter(hidden);
  const topFacts = factsOf(db, [top], hidden).get(top);
  if (topFacts === undefined || topFacts.visible === 0) return EMPTY;

  const traces = new Map<string, StitchedTrace>();
  const junctions: JunctionView[] = [];
  let spansLeft = STITCH_MAX_SPANS;
  let truncated = false;
  const read = (traceId: string, depth: number, facts: TraceFacts): void => {
    const spans = spansOf(
      db,
      db.prepare(`SELECT ${SPAN_COLUMNS} FROM spans WHERE trace_id = ?${cut.sql} ORDER BY start_ns LIMIT ?`).all(idValue(traceId), ...cut.params, Math.min(MAX_LIMIT, spansLeft)),
    );
    const logs = logsOf(db, db.prepare(`SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE trace_id = ?${cut.sql} ORDER BY time_ns LIMIT ${MAX_LIMIT}`).all(idValue(traceId), ...cut.params));
    spansLeft -= spans.length;
    const partial = spans.length < facts.visible;
    truncated ||= partial;
    traces.set(traceId, { traceId, depth, spans, logs, truncated: partial });
  };
  read(top, 0, topFacts);

  let level = [top];
  for (let depth = 1; level.length > 0 && junctions.length < STITCH_MAX_JUNCTIONS; depth++) {
    const found = sidesOf(db, level, "callees", hiddenSet, STITCH_MAX_JUNCTIONS - junctions.length);
    truncated ||= found.truncated;
    const facts = factsOf(db, found.sides.map((side) => side.to.traceId), hidden);
    const next: string[] = [];
    const states: JunctionView[] = [];
    for (const side of found.sides) {
      const id = side.to.traceId;
      const known = facts.get(id);
      let state: JunctionState;
      if (traces.has(id)) state = "repeat";
      else if (known === undefined) state = "missing";
      else if (known.visible === 0) state = "closed";
      else if (depth > STITCH_MAX_DEPTH || traces.size >= STITCH_MAX_TRACES || spansLeft <= 0) state = "cut";
      else {
        state = "open";
        read(id, depth, known);
        next.push(id);
      }
      truncated ||= state === "cut";
      states.push({ ...side, state });
    }
    junctions.push(...withoutPlans(states));
    level = next;
  }
  // The limit of the junctions stopped the walk before the last traces of the tree.
  truncated ||= level.length > 0;

  const above = sidesOf(db, [top], "callers", hiddenSet, STITCH_MAX_JUNCTIONS);
  const aboveFacts = factsOf(db, above.sides.map((side) => side.from.traceId), hidden);
  const callers = above.sides.map((side): JunctionView => {
    const known = aboveFacts.get(side.from.traceId);
    return { ...side, state: known === undefined ? "missing" : known.visible === 0 ? "closed" : "open" };
  });
  return { traces: [...traces.values()], junctions, callers, truncated: truncated || above.truncated };
};

/**
 * This function gives a trace with each trace that continues its work, as one tree. It follows the junctions from the
 * trace of the query down, in the order of their depth. A trace is in the tree one time, so a loop of junctions ends.
 * The limits are `STITCH_MAX_TRACES`, `STITCH_MAX_DEPTH`, `STITCH_MAX_SPANS` and `STITCH_MAX_JUNCTIONS`. `truncated`
 * tells that a limit stopped the read. A trace that the store does not have, or that the reader does not see, gives no
 * traces.
 *
 * One transaction reads the tree, so the answer is one snapshot. Each query is one span `stitch spans` with the names
 * of the semantic conventions of databases.
 */
export const stitchedTrace = (db: DatabaseSync, window: StitchWindow): StitchedAnswer =>
  traceApi.getTracer("@mark1russell7/otel-sink").startActiveSpan(
    "stitch spans",
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_SQLITE,
        [ATTR_DB_OPERATION_NAME]: "stitch",
        [ATTR_DB_COLLECTION_NAME]: "spans",
        [ATTR_DB_QUERY_SUMMARY]: "stitch spans",
      },
    },
    (span) => {
      try {
        const answer = readTransaction(db, () => run(db, window));
        span.setAttributes({
          "otel_sink.stitch.traces": answer.traces.length,
          "otel_sink.stitch.junctions": answer.junctions.length,
          "otel_sink.stitch.complete": !answer.truncated,
        });
        return answer;
      } catch (error) {
        span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        span.end();
      }
    },
  );
