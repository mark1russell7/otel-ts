/** The ids in the store: 16 and 8 bytes in each table, hex digits in each answer, and the schema step of an old file. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { random } from "@mark1russell7/rigor-generators";
import { openDatabase } from "@mark1russell7/sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { seededLogs, seededSpans, withTextIds } from "../bench/fixture.ts";
import { annotations } from "./annotations.ts";
import { traceBatches } from "./grafana.ts";
import { ID_COLUMNS, idBytes, idOfText, idText, idValue } from "./ids.ts";
import { stitchedTrace } from "./junctions.ts";
import { logql } from "./logql.ts";
import { logPage, tracePage } from "./pages.ts";
import { flameSpans } from "./profiles.ts";
import { logs, trace, traceSearch } from "./query.ts";
import { serviceGraph } from "./service-graph.ts";
import { traceShape } from "./shape.ts";
import { openStore, type Store } from "./store.ts";
import { traceql } from "./traceql.ts";

const NOW = Date.now();
const START = NOW - 3_600_000;
const WINDOW = { sinceMs: START - 1, untilMs: NOW, limit: 50 };
const RULES = {
  spans: { maxAgeMs: 86_400_000, maxBytes: 2 ** 26 },
  logs: { maxAgeMs: 86_400_000, maxBytes: 2 ** 26 },
  points: { maxAgeMs: 86_400_000, maxBytes: 2 ** 26 },
  events: [{ pattern: "job.*", maxAgeMs: 86_400_000, maxBytes: 2 ** 24 }],
};
const folder = mkdtempSync(join(tmpdir(), "otel-sink-ids-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The trace of the test: a span with a child, a link of another trace to it, two records, an event and a profile */
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const [ROOT, CHILD] = ["00f067aa0ba902b7", "b7ad6b7169203331"];
const LINKING = "0af7651916cd43dd8448eb211c80319c";
const ns = (ms: number): bigint => BigInt(ms) * 1_000_000n;

/** This function fills a store with 400 seeded spans, 300 seeded records and the rows of the trace of the test. */
const fill = (store: Store): void => {
  const timeMs = (index: number): number => START + index * 1000;
  for (const spans of seededSpans({ seed: "store-ids spans", count: 400, timeMs })) store.insert({ spans });
  for (const rows of seededLogs({ seed: "store-ids logs", count: 300, timeMs })) store.insert({ logs: rows });
  const span = { service: "api", kind: 2, status: 0, attributes: "{}", startNs: ns(NOW - 2000), endNs: ns(NOW - 1000) };
  const record = { service: "api", severity: 9, attributes: "{}", timeNs: ns(NOW - 1500) };
  const stack = { hash: "s1", frames: JSON.stringify([{ name: "work" }]) };
  store.insert({
    spans: [
      { ...span, traceId: TRACE, spanId: ROOT, parentId: null, name: "GET /pay" },
      { ...span, traceId: TRACE, spanId: CHILD, parentId: ROOT, name: "charge", service: "billing" },
      { ...span, traceId: LINKING, spanId: ROOT, parentId: null, name: "retry", links: [{ traceId: TRACE, spanId: CHILD, attributes: "{}" }] },
    ],
    logs: [
      { ...record, body: "paid", traceId: TRACE, spanId: ROOT, eventName: null },
      { ...record, body: "job done", traceId: TRACE, spanId: CHILD, eventName: "job.done" },
      { ...record, body: "no trace", traceId: null, spanId: null, eventName: null },
    ],
    profiles: [
      { service: "api", timeNs: ns(NOW - 2000), durationNs: 1_000_000_000n, sampleType: "cpu", sampleUnit: "nanoseconds", profileId: null, period: null, samples: [{ stack, count: 1, total: 10, offsetsUs: null, span: { traceId: TRACE, spanId: CHILD } }] },
    ],
  });
};

/** The forms of the ids of a store: each form of each column with an id, for example `spans.trace_id blob 16` */
const formsOf = (db: DatabaseSync): string[] =>
  Object.entries(ID_COLUMNS).flatMap(([table, columns]) =>
    columns.flatMap((column) =>
      db
        .prepare(`SELECT DISTINCT typeof(${column}) || ' ' || length(${column}) AS form FROM ${table} WHERE ${column} IS NOT NULL ORDER BY form`)
        .all()
        .map((row) => `${table}.${column} ${String(row["form"])}`),
    ),
  );

/** The answers of the queries that read an id, give an id or join two tables by an id */
const answersOf = (db: DatabaseSync) => {
  const newest = traceSearch(db, WINDOW);
  return {
    trace: trace(db, TRACE),
    upperCase: trace(db, TRACE.toUpperCase()).spans.length,
    batches: traceBatches(db, TRACE),
    search: newest,
    details: newest.map((view) => trace(db, view.traceId)),
    page: tracePage(db, { ...WINDOW, limit: 5 }),
    nextPage: tracePage(db, { ...WINDOW, limit: 5, cursor: tracePage(db, { ...WINDOW, limit: 5 }).next ?? "" }),
    logs: logs(db, WINDOW),
    logPage: logPage(db, WINDOW),
    logql: logql(db, { ...WINDOW, query: `{service=~".+"} | trace_id="${TRACE}"` }, NOW),
    traceql: traceql(db, { ...WINDOW, query: '{ resource.service.name = "api" } > { name = "charge" }' }),
    stitched: stitchedTrace(db, { traceId: TRACE }),
    callers: stitchedTrace(db, { traceId: LINKING }),
    graph: serviceGraph(db, WINDOW, NOW),
    shape: traceShape(db, WINDOW),
    flameOfSpan: flameSpans(db, { ...WINDOW, name: "work", span: CHILD, trace: TRACE }),
    annotations: annotations(db, WINDOW),
  };
};

describe("the ids of a new row", () => {
  it("are 16 and 8 bytes in each table, and no id is a text", () => {
    const store = openStore(":memory:", { rules: RULES });
    try {
      fill(store);
      expect(formsOf(store.db)).toEqual(
        Object.entries(ID_COLUMNS).flatMap(([table, columns]) => columns.map((column) => `${table}.${column} blob ${column.endsWith("trace_id") ? 16 : 8}`)),
      );
    } finally {
      store.close();
    }
  });

  it("are lower-case hex digits in the answers, and each query by an id finds its rows", () => {
    const store = openStore(":memory:", { rules: RULES });
    try {
      fill(store);
      const answers = answersOf(store.db);
      expect(answers.trace.spans.map((span) => [span.traceId, span.spanId, span.parentId])).toEqual([
        [TRACE, ROOT, null],
        [TRACE, CHILD, ROOT],
      ]);
      expect(answers.trace.logs.map((log) => [log.body, log.traceId, log.spanId]).sort()).toEqual([
        ["job done", TRACE, CHILD],
        ["paid", TRACE, ROOT],
      ]);
      expect(answers.trace.linkedBy).toEqual([{ traceId: LINKING, spanId: ROOT, linkedSpanId: CHILD, attributes: {} }]);
      expect(trace(store.db, LINKING).spans[0]?.links).toEqual([{ traceId: TRACE, spanId: CHILD, attributes: {} }]);
      expect(answers.upperCase).toBe(2);
      expect(answers.batches.flatMap((batch) => batch.spans.map((span) => span.spanId)).sort()).toEqual([ROOT, CHILD].sort());
      expect(answers.search.map((view) => view.traceId)).toContain(TRACE);
      expect(answers.traceql.traces.map((view) => view.traceId)).toEqual([TRACE]);
      expect(answers.flameOfSpan.spans.map((span) => span.spanId)).toEqual([CHILD]);
      expect(answers.shape.crossService).toBeGreaterThan(0);
      expect(answers.graph.edges.map((edge) => `${edge.client} ${edge.server}`)).toContain("api billing");
    } finally {
      store.close();
    }
  });
});

describe("the schema step of the ids", () => {
  it("writes the ids of an old file as bytes, and each answer stays the same", () => {
    const path = join(folder, "old.db");
    const first = openStore(path, { rules: RULES });
    fill(first);
    const before = answersOf(first.db);
    const [forms, sizes] = [formsOf(first.db), first.sizes()];
    first.close();
    const old = openDatabase(path);
    withTextIds(old);
    expect(formsOf(old).filter((form) => form.includes("blob"))).toEqual([]);
    expect(formsOf(old)).toContain("spans.trace_id text 32");
    old.close();

    const store = openStore(path, { rules: RULES });
    try {
      expect(formsOf(store.db)).toEqual(forms);
      expect(answersOf(store.db)).toEqual(before);
      // The step counts no row two times, and the prune still deletes the links and the samples of the old rows.
      expect(store.sizes()).toEqual(sizes);
      store.prune(NOW + 10 * 86_400_000);
      const rows = (table: string): number => Number(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.["n"]);
      expect(["spans", "logs", "events", "span_links", "samples"].map(rows)).toEqual([0, 0, 0, 0, 0]);
    } finally {
      store.close();
    }
  });

  it("keeps the search of the indexes of the ids", () => {
    const store = openStore(":memory:");
    try {
      const names = store.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND (name LIKE '%trace' OR name LIKE 'span_links%') ORDER BY name").all();
      expect(names.map((row) => row["name"])).toEqual(["events_trace", "logs_trace", "span_links_linked", "span_links_span", "spans_trace"]);
      const plan = store.db.prepare(`EXPLAIN QUERY PLAN SELECT ${idText("s.span_id")} FROM json_each(?) k CROSS JOIN spans s ON s.trace_id = ${idOfText("k.value")}`).all("[]");
      expect(plan.map((row) => String(row["detail"])).join("\n")).toMatch(/SEARCH s USING (COVERING )?INDEX spans_trace \(trace_id=\?\)/);
    } finally {
      store.close();
    }
  });
});

describe("the functions of an id", () => {
  const store = openStore(":memory:");
  afterAll(() => store.close());
  const there = store.db.prepare(`SELECT ${idText("v")} AS text, length(CAST(v AS BLOB)) AS bytes, v = ${idOfText("?2")} AS same FROM (SELECT ?1 AS v)`);

  it("gives each id of hex digits back, in the same form from the program and from SQL", () => {
    const draw = random("store-ids");
    for (let length = 1; length <= 40; length++) {
      for (let turn = 0; turn < 10; turn++) {
        const id = Array.from({ length }, () => draw.below(16).toString(16)).join("");
        expect({ ...there.get(idValue(id), id) }).toEqual({ text: id, bytes: idBytes(id), same: 1 });
      }
    }
  });

  it("keeps the text of an id with an odd count of digits, and null", () => {
    expect([idValue("abc"), idValue(null), idBytes("abc"), idBytes(null)]).toEqual(["abc", null, 3, 0]);
    expect(idValue("ABCD")).toEqual(Buffer.from([0xab, 0xcd]));
  });
});
