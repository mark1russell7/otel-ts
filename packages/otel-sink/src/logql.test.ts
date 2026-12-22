import { describe, expect, it } from "vitest";
import { logs as logExport, spanId, traceId } from "./fixtures.test-util.ts";
import { compileLogql, labelPaths, logfmtValue, logql, LogqlError, logqlWindowProblems, logsSql, MAX_PATTERN, seriesSql, type LogqlSeries, type SqlPart } from "./logql.ts";
import { logRows } from "./otlp.ts";
import { openStore, type Store } from "./store.ts";

const T0 = 1_700_000_000_000;
const NOW = T0 + 6000;

const J1 = '{"level":"info","status":200,"route":"/"}';
const J6 = '{"level":"info","status":201,"route":"/"}';
const J2 = '{"level":"error","status":500,"route":"/pay"}';
const L3 = 'level=info status=200 msg="card accepted"';
const L4 = 'level=warn status=429 msg="slow down"';
const P5 = "plain text with aaaa";

/**
 * A store with six log records: four of the service `api` (three with a JSON body, one with a logfmt body) and two of
 * the service `billing` (one logfmt, one plain). The times are T0 + 1000 ms to T0 + 5000 ms.
 */
function seeded(extra: readonly { readonly timeMs: number; readonly body: string }[] = []): Store {
  const store = openStore(":memory:");
  const api = logRows(
    logExport([
      { timeMs: T0 + 1000, severity: 9, body: J1, attributes: { "http.route": "/", env: "prod" } },
      { timeMs: T0 + 1500, severity: 9, body: J6, attributes: { "http.route": "/", env: "prod" } },
      { timeMs: T0 + 2000, severity: 17, body: J2, attributes: { "http.route": "/pay", env: "prod" } },
      { timeMs: T0 + 3000, severity: 9, body: L3, attributes: { "http.route": "/pay", env: "dev" } },
    ]),
  );
  const billing = logRows(
    logExport([{ timeMs: T0 + 4000, severity: 13, body: L4, attributes: { env: "prod" } }, { timeMs: T0 + 5000, severity: 9, body: P5 }, ...extra.map((e) => ({ ...e, severity: 9 }))]),
  ).map((row) => ({ ...row, service: "billing" }));
  store.insert({ logs: [...api, ...billing] });
  return store;
}

const WINDOW = { sinceMs: T0, limit: 50 };

// The expected SQL of the label values, as the compiler writes them
const text = (column: string): string => `CASE json_type(${column}, ?) WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE CAST(json_extract(${column}, ?) AS TEXT) END`;
const attr = text("attributes");
const json = `CASE WHEN json_valid(body) THEN ${text("body")} END`;
const path = (key: string): [string, string] => [`$."${key}"`, `$."${key}"`];

/** A row of the table of log queries: the query, the expected conditions and the expected bodies, the newest first */
interface LogRowCase {
  readonly query: string;
  readonly where: readonly SqlPart[];
  readonly bodies: readonly string[];
}

const LOG_CASES: readonly LogRowCase[] = [
  { query: '{service="api"}', where: [{ sql: "COALESCE(service, '') = ?", params: ["api"] }], bodies: [L3, J2, J6, J1] },
  { query: '{service!="api"}', where: [{ sql: "COALESCE(service, '') != ?", params: ["api"] }], bodies: [P5, L4] },
  { query: '{service=~"bill.*"}', where: [{ sql: "logql_match(?, COALESCE(service, ''), 1) = 1", params: ["bill.*"] }], bodies: [P5, L4] },
  // A label matcher matches the whole value: `a.*` does not match `billing`.
  { query: '{service!~"a.*"}', where: [{ sql: "logql_match(?, COALESCE(service, ''), 1) = 0", params: ["a.*"] }], bodies: [P5, L4] },
  { query: '{env="prod"}', where: [{ sql: `COALESCE(${attr}, '') = ?`, params: [...path("env"), "prod"] }], bodies: [L4, J2, J6, J1] },
  // A missing label has the value "".
  { query: '{env=""}', where: [{ sql: `COALESCE(${attr}, '') = ?`, params: [...path("env"), ""] }], bodies: [P5] },
  // http_route reads the attribute http_route, then http.route.
  {
    query: '{http_route="/pay"}',
    where: [{ sql: `COALESCE(COALESCE(${attr}, ${attr}), '') = ?`, params: [...path("http_route"), ...path("http.route"), "/pay"] }],
    bodies: [L3, J2],
  },
  {
    query: '{service="api"} |= "card"',
    where: [
      { sql: "COALESCE(service, '') = ?", params: ["api"] },
      { sql: "instr(COALESCE(body, ''), ?) > 0", params: ["card"] },
    ],
    bodies: [L3],
  },
  {
    query: '{service="api"} != "error"',
    where: [
      { sql: "COALESCE(service, '') = ?", params: ["api"] },
      { sql: "instr(COALESCE(body, ''), ?) = 0", params: ["error"] },
    ],
    bodies: [L3, J6, J1],
  },
  {
    query: '{service="billing"} |~ "a{4}"',
    where: [
      { sql: "COALESCE(service, '') = ?", params: ["billing"] },
      { sql: "logql_match(?, COALESCE(body, ''), 0) = 1", params: ["a{4}"] },
    ],
    bodies: [P5],
  },
  {
    query: '{service=~".+"} !~ "^level="',
    where: [
      { sql: "logql_match(?, COALESCE(service, ''), 1) = 1", params: [".+"] },
      { sql: "logql_match(?, COALESCE(body, ''), 0) = 0", params: ["^level="] },
    ],
    bodies: [P5, J2, J6, J1],
  },
  {
    query: '{service="api"} | json | level="error"',
    where: [
      { sql: "COALESCE(service, '') = ?", params: ["api"] },
      { sql: `COALESCE(COALESCE(${attr}, ${json}), '') = ?`, params: [...path("level"), ...path("level"), "error"] },
    ],
    bodies: [J2],
  },
  {
    query: '{service="api"} | json | status >= 500',
    where: [
      { sql: "COALESCE(service, '') = ?", params: ["api"] },
      { sql: `logql_number(COALESCE(${attr}, ${json})) >= ?`, params: [...path("status"), ...path("status"), 500] },
    ],
    bodies: [J2],
  },
  {
    query: '{env="prod"} | logfmt | status > 300',
    where: [
      { sql: `COALESCE(${attr}, '') = ?`, params: [...path("env"), "prod"] },
      { sql: `logql_number(COALESCE(${attr}, logql_logfmt(body, ?))) > ?`, params: [...path("status"), "status", 300] },
    ],
    bodies: [L4],
  },
  {
    query: '{service="api"} | logfmt | msg=~"card.*"',
    where: [
      { sql: "COALESCE(service, '') = ?", params: ["api"] },
      { sql: `logql_match(?, COALESCE(COALESCE(${attr}, logql_logfmt(body, ?)), ''), 1) = 1`, params: ["card.*", ...path("msg"), "msg"] },
    ],
    bodies: [L3],
  },
  {
    query: '{service="api"} | json | level="info" or status == 500',
    where: [
      { sql: "COALESCE(service, '') = ?", params: ["api"] },
      {
        sql: `(COALESCE(COALESCE(${attr}, ${json}), '') = ? OR logql_number(COALESCE(${attr}, ${json})) = ?)`,
        params: [...path("level"), ...path("level"), "info", ...path("status"), ...path("status"), 500],
      },
    ],
    bodies: [J2, J6, J1],
  },
  {
    query: '{service="billing"} | logfmt | level="warn", status < 500',
    where: [
      { sql: "COALESCE(service, '') = ?", params: ["billing"] },
      {
        sql: `(COALESCE(COALESCE(${attr}, logql_logfmt(body, ?)), '') = ? AND logql_number(COALESCE(${attr}, logql_logfmt(body, ?))) < ?)`,
        params: [...path("level"), "level", "warn", ...path("status"), "status", 500],
      },
    ],
    bodies: [L4],
  },
  {
    query: '{service="api"} | json | (level="error" or level="info"), route != "/"',
    where: [
      { sql: "COALESCE(service, '') = ?", params: ["api"] },
      {
        sql: `((COALESCE(COALESCE(${attr}, ${json}), '') = ? OR COALESCE(COALESCE(${attr}, ${json}), '') = ?) AND COALESCE(COALESCE(${attr}, ${json}), '') != ?)`,
        params: [...path("level"), ...path("level"), "error", ...path("level"), ...path("level"), "info", ...path("route"), ...path("route"), "/"],
      },
    ],
    bodies: [J2],
  },
  // Two parsers: the last parser comes first, then the one before it.
  {
    query: '{service="api"} | json | logfmt | level="info"',
    where: [
      { sql: "COALESCE(service, '') = ?", params: ["api"] },
      { sql: `COALESCE(COALESCE(${attr}, logql_logfmt(body, ?), ${json}), '') = ?`, params: [...path("level"), "level", ...path("level"), "info"] },
    ],
    bodies: [L3, J6, J1],
  },
  // A value with SQL in it is a parameter: it does not change the statement.
  { query: "{service=\"x' OR 1=1 --\"}", where: [{ sql: "COALESCE(service, '') = ?", params: ["x' OR 1=1 --"] }], bodies: [] },
];

/** A row of the table of metric queries: the query, the expected plan and the expected series (times from T0) */
interface SeriesCase {
  readonly query: string;
  readonly where: readonly SqlPart[];
  readonly metric: { readonly function: string; readonly rangeMs: number; readonly aggregation: { readonly op: string; readonly by: readonly string[] } | null };
  readonly series: readonly { readonly labels: Record<string, string>; readonly points: readonly (readonly [number, number])[] }[];
}

const API = { sql: "COALESCE(service, '') = ?", params: ["api"] };
const BILLING = { sql: "COALESCE(service, '') = ?", params: ["billing"] };

const SERIES_CASES: readonly SeriesCase[] = [
  // Without an aggregation, each stream (the service and the attributes) is a series.
  {
    query: 'count_over_time({service="billing"}[2s])',
    where: [BILLING],
    metric: { function: "count_over_time", rangeMs: 2000, aggregation: null },
    series: [
      { labels: { env: "prod", service: "billing" }, points: [[4000, 1]] },
      { labels: { service: "billing" }, points: [[6000, 1]] },
    ],
  },
  {
    query: 'sum by (service) (count_over_time({service=~".+"}[2s]))',
    where: [{ sql: "logql_match(?, COALESCE(service, ''), 1) = 1", params: [".+"] }],
    metric: { function: "count_over_time", rangeMs: 2000, aggregation: { op: "sum", by: ["service"] } },
    series: [
      { labels: { service: "api" }, points: [[2000, 3], [4000, 1]] },
      { labels: { service: "billing" }, points: [[4000, 1], [6000, 1]] },
    ],
  },
  {
    query: 'rate({service="api"}[2s])',
    where: [API],
    metric: { function: "rate", rangeMs: 2000, aggregation: null },
    series: [
      { labels: { env: "dev", http_route: "/pay", service: "api" }, points: [[4000, 0.5]] },
      { labels: { env: "prod", http_route: "/", service: "api" }, points: [[2000, 1]] },
      { labels: { env: "prod", http_route: "/pay", service: "api" }, points: [[2000, 0.5]] },
    ],
  },
  {
    query: 'sum(rate({service="api"}[2s]))',
    where: [API],
    metric: { function: "rate", rangeMs: 2000, aggregation: { op: "sum", by: [] } },
    series: [{ labels: {}, points: [[2000, 1.5], [4000, 0.5]] }],
  },
  {
    query: 'max by (env) (count_over_time({service="api"}[4s]))',
    where: [API],
    metric: { function: "count_over_time", rangeMs: 4000, aggregation: { op: "max", by: ["env"] } },
    series: [
      { labels: { env: "dev" }, points: [[4000, 1], [6000, 1]] },
      { labels: { env: "prod" }, points: [[2000, 2], [4000, 2]] },
    ],
  },
  {
    query: 'avg by (env) (count_over_time({service="api"}[4s]))',
    where: [API],
    metric: { function: "count_over_time", rangeMs: 4000, aggregation: { op: "avg", by: ["env"] } },
    series: [
      { labels: { env: "dev" }, points: [[4000, 1], [6000, 1]] },
      { labels: { env: "prod" }, points: [[2000, 1.5], [4000, 1.5]] },
    ],
  },
  {
    query: 'sum by (service) (bytes_over_time({service="billing"}[2s]))',
    where: [BILLING],
    metric: { function: "bytes_over_time", rangeMs: 2000, aggregation: { op: "sum", by: ["service"] } },
    series: [{ labels: { service: "billing" }, points: [[4000, Buffer.byteLength(L4)], [6000, Buffer.byteLength(P5)]] }],
  },
  // `by` reads the extracted labels. A record with no label is in the series with no labels.
  {
    query: 'sum by (level) (count_over_time({service="api"} | json [4s]))',
    where: [API],
    metric: { function: "count_over_time", rangeMs: 4000, aggregation: { op: "sum", by: ["level"] } },
    series: [
      { labels: {}, points: [[4000, 1], [6000, 1]] },
      { labels: { level: "error" }, points: [[2000, 1], [4000, 1]] },
      { labels: { level: "info" }, points: [[2000, 2], [4000, 2]] },
    ],
  },
  {
    query: 'sum(count_over_time({service="api"}[2s] |= "card"))',
    where: [API, { sql: "instr(COALESCE(body, ''), ?) > 0", params: ["card"] }],
    metric: { function: "count_over_time", rangeMs: 2000, aggregation: { op: "sum", by: [] } },
    series: [{ labels: {}, points: [[4000, 1]] }],
  },
];

/** A row of the table of refusals: the query, the position of the problem, and a part of the problem text */
const REFUSALS: readonly (readonly [string, number, RegExp])[] = [
  ['{service="api"', 14, /not valid LogQL/],
  ["{a=}", 3, /not valid LogQL/],
  ['{"a"="b"}', 1, /not valid LogQL/],
  ['{service="api"} | line_format "x"', 18, /"line_format"/],
  ['{service="api"} | regexp "(?P<x>.)"', 18, /"regexp"/],
  ['{service="api"} | json x="y"', 18, /"json"/],
  ['{service="api"} | logfmt --strict', 18, /"logfmt"/],
  ['{service="api"} | latency > 1s', 18, /"latency"/],
  ['{service="api"} |> "<_>"', 16, /"\|>"/],
  ['{service="api"} |= "a" or "b"', 23, /"or"/],
  ['{service="api"} |= ip("1.2.3.4")', 19, /"ip"/],
  ['quantile_over_time(0.9, {a="b"} | unwrap x [5m])', 0, /"quantile_over_time"/],
  ['sum without (x) (rate({a="b"}[1m]))', 4, /"without"/],
  ['topk(2, rate({a="b"}[1m]))', 0, /"topk"/],
  ['sum(rate({a="b"}[1m])) / 2', 0, /"sum"/],
  ['sum(max by (a) (rate({a="b"}[1m])))', 4, /"max"/],
  ['rate({a="b"}[1m] offset 5m)', 17, /"offset"/],
  ['count_over_time({a="b"}[0s])', 24, /range must be a duration/],
  ['count_over_time({a="b"}[31d])', 24, /range must be a duration/],
  ['{service=~"(a"}', 10, /regular expression is not valid/],
  [`{service=~"${"a".repeat(MAX_PATTERN + 1)}"}`, 10, /at most 256 characters/],
  ['{service=~"((a{1,100}){1,100}){1,100}"}', 10, /regular expression is not valid/],
  ['{service="\\x41"}', 9, /escape/],
];

describe("LogQL log queries", () => {
  for (const row of LOG_CASES) {
    it(`compiles and runs ${row.query}`, () => {
      const plan = compileLogql(row.query);
      expect([plan.kind, plan.where, plan.metric]).toEqual(["logs", row.where, null]);
      const sql = logsSql(plan, WINDOW);
      // Each value of the query is a parameter, not a part of the statement.
      for (const where of row.where) for (const param of where.params) if (typeof param === "string" && param.length > 2) expect(sql.sql).not.toContain(param);
      const store = seeded();
      try {
        const answer = logql(store.db, { ...WINDOW, query: row.query }, NOW);
        expect(answer.kind).toBe("logs");
        expect(answer.kind === "logs" ? answer.records.map((r) => r.body) : []).toEqual(row.bodies);
      } finally {
        store.close();
      }
    });
  }

  it("gives the pages of a query with the count of all the matches, and the cursor of a page keeps the filters", () => {
    const store = seeded();
    try {
      const window = { ...WINDOW, query: '{service=~".+"}' };
      const plain = logql(store.db, window, NOW);
      const all = plain.kind === "logs" ? plain.records : [];
      expect(plain).toEqual({ kind: "logs", records: all });
      const bodies: (string | null)[] = [];
      let cursor: string | undefined;
      for (let i = 0; i <= all.length; i++) {
        const page = logql(store.db, { ...window, limit: 1, ...(cursor === undefined ? { pages: true } : { cursor }) }, NOW);
        if (page.kind !== "logs") throw new Error("not a log query");
        expect([page.records.length, page.total]).toEqual([1, all.length]);
        bodies.push(...page.records.map((record) => record.body));
        if (page.next === null || page.next === undefined) break;
        cursor = page.next;
      }
      expect(all.length).toBeGreaterThan(2);
      expect(bodies.toSorted()).toEqual(all.map((record) => record.body).toSorted());
    } finally {
      store.close();
    }
    expect(logqlWindowProblems({ ...WINDOW, query: '{a="b"}', cursor: "1-2" }, NOW)).toEqual(["cursor must be the field next of a page of logs"]);
  });

  it("gives each record in the shape of /api/logs, and keeps the window and the limit", () => {
    const store = seeded();
    try {
      const answer = logql(store.db, { sinceMs: T0 + 1500, untilMs: T0 + 3000, limit: 1, query: '{service="api"}' }, NOW);
      expect(answer).toEqual({
        kind: "logs",
        records: [{ timeMs: T0 + 2000, service: "api", severity: 17, body: J2, traceId: null, spanId: null, attributes: { "http.route": "/pay", env: "prod" }, eventName: null, resource: { "service.name": "api" }, scope: null }],
      });
    } finally {
      store.close();
    }
  });
});

describe("LogQL trace and span ids", () => {
  /** The bodies of the records of a query over four records: two of trace 1, one of trace 2 and one with no trace */
  const bodiesOf = (query: string): readonly (string | null)[] => {
    const store = openStore(":memory:");
    try {
      store.insert({
        logs: logRows(
          logExport([
            { timeMs: T0 + 1000, severity: 9, body: "one", trace: 1 },
            { timeMs: T0 + 2000, severity: 9, body: "two", trace: 2, attributes: { trace_id: traceId(1) } },
            { timeMs: T0 + 3000, severity: 9, body: "attribute", attributes: { trace_id: traceId(1), span_id: spanId(7) } },
            { timeMs: T0 + 4000, severity: 9, body: "none" },
          ]),
        ),
      });
      const answer = logql(store.db, { ...WINDOW, query }, NOW);
      return answer.kind === "logs" ? answer.records.map((r) => r.body) : [];
    } finally {
      store.close();
    }
  };

  it("gives the records of one trace for the label trace_id: the id of the record first, then its attribute", () => {
    // The record "two" has trace 2: its attribute trace_id does not count. The record "attribute" has no trace id.
    expect(bodiesOf(`{service="api"} | trace_id="${traceId(1)}"`)).toEqual(["attribute", "one"]);
    expect(bodiesOf(`{service="api"} | trace_id="${traceId(2)}"`)).toEqual(["two"]);
    expect(bodiesOf(`{service=~".+"} | trace_id=~"${traceId(1)}|${traceId(9)}"`)).toEqual(["attribute", "one"]);
  });

  it("gives the records of one span for the label span_id, and a record with no id has the value \"\"", () => {
    expect(bodiesOf(`{service="api"} | span_id="${spanId(1)}"`)).toEqual(["two", "one"]);
    expect(bodiesOf(`{service="api"} | span_id="${spanId(7)}"`)).toEqual(["attribute"]);
    expect(bodiesOf('{service="api"} | trace_id=""')).toEqual(["none"]);
  });

  it("reads the trace id in the stream selector too", () => {
    expect(bodiesOf(`{trace_id="${traceId(2)}"}`)).toEqual(["two"]);
  });
});

describe("LogQL metric queries", () => {
  for (const row of SERIES_CASES) {
    it(`compiles and runs ${row.query}`, () => {
      const plan = compileLogql(row.query);
      const metric = plan.metric;
      expect([plan.kind, plan.where]).toEqual(["series", row.where]);
      expect({ ...metric, aggregation: metric?.aggregation === null || metric === null ? null : { op: metric.aggregation.op, by: metric.aggregation.by } }).toEqual(row.metric);
      expect(seriesSql(plan, WINDOW, NOW, 2000).sql).toMatch(/^WITH RECURSIVE steps\(t\)/);
      const store = seeded();
      try {
        const answer = logql(store.db, { ...WINDOW, query: row.query, stepMs: 2000 }, NOW) as LogqlSeries;
        expect(answer.kind).toBe("series");
        expect(answer.stepMs).toBe(2000);
        expect(answer.series.map((s) => ({ labels: s.labels, points: s.points.map((p) => [p.timeMs - T0, p.value]) }))).toEqual(row.series);
      } finally {
        store.close();
      }
    });
  }

  it("keeps the first `limit` series, and gives a default step of about 100 points", () => {
    const store = seeded();
    try {
      const answer = logql(store.db, { ...WINDOW, limit: 1, query: 'rate({service="api"}[2s])' }, T0 + 200_000) as LogqlSeries;
      expect([answer.series.length, answer.truncated, answer.stepMs]).toEqual([1, true, 2000]);
    } finally {
      store.close();
    }
  });

  it("refuses a step that gives more than the most points", () => {
    expect(logqlWindowProblems({ ...WINDOW, query: "{a=\"b\"}", stepMs: 1 }, NOW)).toEqual(["step must give at most 1000 points in the window"]);
    expect(logqlWindowProblems({ ...WINDOW, query: " ", stepMs: 0 }, NOW)).toEqual(["query must be a LogQL query of 1 to 4096 characters", "step must be a whole number of milliseconds from 1"]);
  });
});

describe("LogQL refusals", () => {
  for (const [query, position, message] of REFUSALS) {
    it(`refuses ${query.slice(0, 60)} at position ${position}`, () => {
      let error: unknown;
      try {
        compileLogql(query);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(LogqlError);
      expect([(error as LogqlError).position, (error as LogqlError).message]).toEqual([position, expect.stringMatching(message)]);
    });
  }
});

describe("LogQL safety", () => {
  it("runs a hostile regular expression in linear time", () => {
    // With a backtracking engine, (a+)+$ and (a|aa)*c on a long run of `a` take longer than the age of the universe.
    const hostile = `${"a".repeat(50_000)}!`;
    const store = seeded([{ timeMs: T0 + 5500, body: hostile }]);
    try {
      const started = performance.now();
      const found = ["(a+)+$", "(a|aa)*c", "(a*)*b", "(x+x+)+y"].map((pattern) => {
        const answer = logql(store.db, { ...WINDOW, query: `{service="billing"} |~ "${pattern}"` }, NOW);
        return answer.kind === "logs" ? answer.records.map((r) => r.body) : [];
      });
      // Only the plain body ends with a run of `a`. The hostile body ends with `!`.
      expect(found).toEqual([[P5], [], [], []]);
      expect(performance.now() - started).toBeLessThan(5000);
    } finally {
      store.close();
    }
  });

  it("refuses a label name with a quote or a path character before it goes into a JSON path", () => {
    for (const name of ['a"b', "a.b", "$.x", "a[0]", "a b", "", "1a", 'x"); DROP TABLE logs; --']) {
      expect(() => labelPaths(name)).toThrow(LogqlError);
    }
    expect(labelPaths("http_route")).toEqual(['$."http_route"', '$."http.route"']);
    expect(labelPaths("env")).toEqual(['$."env"']);
  });

  it("reads the values of a logfmt line", () => {
    expect(logfmtValue('a=1 b="x \\" y" c', "b")).toBe('x " y');
    expect(logfmtValue('a=1 b="x" c', "c")).toBe("");
    expect(logfmtValue("a=1", "z")).toBeNull();
    expect(logfmtValue("=x a=2", "a")).toBe("2");
  });
});
