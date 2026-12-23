import { describe, expect, it } from "vitest";
import {
  attributeEntries,
  attributeText,
  barRange,
  levelOf,
  LOGQL_EXAMPLES,
  logqlParams,
  logParams,
  logVolume,
  positionOf,
  problemOf,
  rangeOf,
  readLogql,
  readLogqlLogs,
  readLogqlSeries,
  readLogs,
  readResource,
  readScope,
  readSeries,
  readServices,
  recordEntries,
  RESOURCE_FIRST,
  resourceEntries,
  scopeText,
  seriesName,
  seriesTable,
  severityName,
  SEVERITY_LEVELS,
  seriesStats,
  valueText,
  type LogRow,
} from "./model.ts";
import { sampleLogs, sampleQuery } from "./sample.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

describe("severity levels", () => {
  it("gives each number from 1 to 24 the level of its group of four", () => {
    for (let n = 1; n <= 24; n += 1) expect(levelOf(n)).toBe(SEVERITY_LEVELS[Math.floor((n - 1) / 4)]);
    expect(severityName(9)).toBe("INFO");
    expect(severityName(16)).toBe("WARN");
    expect(severityName(24)).toBe("FATAL");
  });

  it("gives UNSET for no number and for a number outside 1 to 24", () => {
    for (const n of [null, 0, 25, -3, 2.5]) expect(severityName(n)).toBe("UNSET");
  });
});

describe("query parameters", () => {
  it("gives the window of a preset and leaves out the empty filters", () => {
    const range = rangeOf("15m", NOW);
    expect(range).toEqual({ fromMs: NOW - 900_000, toMs: NOW });
    expect(logParams({ range, service: "" })).toEqual({ since: NOW - 900_000, until: NOW, limit: 500 });
    expect(logParams({ range, service: "gateway", severity: 13, limit: 20 })).toEqual({ since: NOW - 900_000, until: NOW, limit: 20, service: "gateway", severity: 13 });
  });

  it("gives the last hour for an unknown preset", () => {
    expect(rangeOf("nope", NOW)).toEqual({ fromMs: NOW - 3_600_000, toMs: NOW });
  });
});

describe("decoders", () => {
  it("reads the rows of the logs route of the sink, and skips a row that is not a log record", () => {
    // A row as the logs route of the sink answers it (LogView of @mark1russell7/otel-sink)
    const view = { timeMs: NOW, service: "api", severity: 17, body: "boom", traceId: "a".repeat(32), spanId: "b".repeat(16), attributes: { k: 1 }, eventName: null };
    const rows = readLogs([view, { body: "no time" }, 7, { timeMs: NOW, service: "api", severity: null, body: { code: 3 }, traceId: null, spanId: null, attributes: {} }]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ severity: 17, body: "boom", traceId: "a".repeat(32) });
    expect(rows[1]).toMatchObject({ severity: null, body: '{"code":3}', traceId: null });
  });

  it("reads the resource and the scope of a record of otel-sink 0.4.10, and null for a record from before", () => {
    const record = { timeMs: NOW, service: "api", resource: { "service.name": "api", "host.name": "h1" }, scope: { name: "lib", version: "1.2.0" } };
    expect(readLogs([record])[0]).toMatchObject({ resource: { "service.name": "api", "host.name": "h1" }, scope: { name: "lib", version: "1.2.0" } });
    // A row from before 0.4.10 has null in both fields, or no fields at all.
    expect(readLogs([{ timeMs: NOW, service: "api", resource: null, scope: null }, { timeMs: NOW, service: "api" }]).map((r) => [r.resource, r.scope])).toEqual([
      [null, null],
      [null, null],
    ]);
    expect(readScope({ scope: { name: "lib", version: null } })).toEqual({ name: "lib", version: null });
    expect(readScope({ scope: { name: "" } })).toBeNull();
    expect(readScope({ scope: "lib" })).toBeNull();
    expect(readResource({ resource: [1, 2] })).toBeNull();
  });
});

describe("the resource and the attributes of a record", () => {
  it("puts the keys that name the process first, in their order, then the others by name", () => {
    const resource = {
      "telemetry.sdk.name": "opentelemetry",
      "service.name": "api",
      "process.pid": 4100,
      "deployment.environment.name": "prod",
      "host.arch": "amd64",
      "service.version": "1.2.0",
      "host.name": "h1",
    };
    expect(resourceEntries(resource)).toEqual([
      ["service.version", "1.2.0"],
      ["host.name", "h1"],
      ["process.pid", "4100"],
      ["deployment.environment.name", "prod"],
      ["host.arch", "amd64"],
      ["service.name", "api"],
      ["telemetry.sdk.name", "opentelemetry"],
    ]);
    expect(RESOURCE_FIRST).toEqual(["service.version", "service.instance.id", "host.name", "process.pid", "deployment.environment.name"]);
  });

  it("leaves out a first key that the resource does not have, and gives no rows for no resource", () => {
    expect(resourceEntries({ "host.name": "h1", a: true })).toEqual([
      ["host.name", "h1"],
      ["a", "true"],
    ]);
    expect(resourceEntries(null)).toEqual([]);
    expect(resourceEntries({})).toEqual([]);
  });

  it("puts the context keys of a record first, in one fixed order, and the other attributes after them by name", () => {
    const attributes = { "url.path": "/a", "client.address": "192.0.2.1", "enduser.id": "u1", "http.route": "/a", workspace: "w1", "request.id": "r1", "session.id": "s1", "record.id": "n1", "otel_ts.workspace.id": "w2" };
    expect(recordEntries(attributes)).toEqual({
      context: [
        ["enduser.id", "u1"],
        ["session.id", "s1"],
        ["request.id", "r1"],
        ["record.id", "n1"],
        ["otel_ts.workspace.id", "w2"],
        ["workspace", "w1"],
        ["client.address", "192.0.2.1"],
      ],
      others: [
        ["http.route", "/a"],
        ["url.path", "/a"],
      ],
    });
    expect(recordEntries({})).toEqual({ context: [], others: [] });
  });

  it("gives the text of each attribute value and of a scope", () => {
    expect(attributeText("x")).toBe("x");
    expect(attributeText(3)).toBe("3");
    expect(attributeText(["a", 1])).toBe('["a",1]');
    expect(attributeText(undefined)).toBe("undefined");
    expect(attributeEntries({ b: 1, a: "x" })).toEqual([
      ["a", "x"],
      ["b", "1"],
    ]);
    expect(scopeText({ name: "lib", version: "1.2.0" })).toBe("lib 1.2.0");
    expect(scopeText({ name: "lib", version: null })).toBe("lib");
  });

  it("reads rows from a field rows, and gives no rows for an answer of another shape", () => {
    // A row as the services route of the sink answers it (ServiceView of @mark1russell7/otel-sink)
    const view = { service: "api", spans: 4, failed: 1, errorRate: 0.25, slowestMs: 9 };
    expect(readServices({ rows: [view] })).toEqual([{ service: "api", spans: 4, failed: 1 }]);
    expect(readServices("nope")).toEqual([]);
    expect(readLogs({ problems: ["bad"] })).toEqual([]);
  });

  it("gives the problems of a 400 answer as the problem text", () => {
    expect(problemOf({ problems: ["since must be a number", "limit too big"] })).toBe("since must be a number; limit too big");
    expect(problemOf(new Error("offline"))).toBe("offline");
  });
});

describe("log volume", () => {
  it("counts each record of the range once, in its bucket and level", () => {
    const range = rangeOf("1h", NOW);
    const rows = sampleLogs(NOW);
    const volume = logVolume(rows, range, 12);
    expect(volume).toHaveLength(12);
    const total = volume.reduce((sum, b) => sum + Object.values(b.counts).reduce((a, c) => a + c, 0), 0);
    expect(total).toBe(rows.filter((r) => r.timeMs >= range.fromMs && r.timeMs <= range.toMs).length);
    expect(volume.at(-1)?.counts.INFO).toBeGreaterThan(0);
  });

  it("gives the range of the bar at a time, and no range where there is no bar", () => {
    const range = { fromMs: 1000, toMs: 5000 };
    const row = (timeMs: number) => ({ ...sampleLogs(NOW)[0]!, timeMs });
    const rows = [row(1000), row(2999), row(5000)];
    expect(barRange(rows, range, 4, 1999)).toEqual({ fromMs: 1000, toMs: 2000 });
    expect(barRange(rows, range, 4, 2000)).toEqual({ fromMs: 2000, toMs: 3000 });
    // The last bucket holds the end of the range, as in the log volume.
    expect(barRange(rows, range, 4, 5000)).toEqual({ fromMs: 4000, toMs: 5000 });
    // The third bucket has no record, so it has no bar. A time out of the range has no bucket.
    expect(barRange(rows, range, 4, 3500)).toBeUndefined();
    expect(barRange(rows, range, 4, 999)).toBeUndefined();
    expect(barRange(rows, range, 4, 5001)).toBeUndefined();
  });

});

describe("sample query", () => {
  it("filters as the sink does: service, least severity, newest first and the limit", async () => {
    const query = sampleQuery(NOW);
    const rows = readLogs(await query("logs", logParams({ range: rangeOf("1h", NOW), service: "gateway", severity: 13, limit: 10 })));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(rows.every((r) => r.service === "gateway" && (r.severity ?? 0) >= 13)).toBe(true);
    expect(rows.map((r) => r.timeMs)).toEqual([...rows.map((r) => r.timeMs)].sort((a, b) => b - a));
  });
});

describe("LogQL", () => {
  const range = rangeOf("1h", NOW);

  it("gives the parameters of the route logql, with the query trimmed and the empty filters left out", () => {
    expect(logqlParams({ range, query: ' {service="api"} ' })).toEqual({ query: '{service="api"}', since: NOW - 3_600_000, until: NOW, limit: 500 });
    expect(logqlParams({ range, query: "q", service: "api", limit: 20, stepMs: 1500.4 })).toEqual({ query: "q", since: NOW - 3_600_000, until: NOW, limit: 20, service: "api", step: 1500 });
  });

  it("gives the position of a 400 answer of the route logql, and no position for other errors", () => {
    expect(positionOf({ problems: ["unknown stage (at position 21)"], position: 21 })).toBe(21);
    expect(problemOf({ problems: ["unknown stage (at position 21)"], position: 21 })).toBe("unknown stage (at position 21)");
    for (const error of [{ problems: ["since must be a number"] }, { position: -1 }, { position: 2.5 }, { position: "3" }, new Error("offline"), null]) expect(positionOf(error)).toBeUndefined();
  });

  it("reads the records of a log query in the shape of the logs route, and skips a record that is not a log record", () => {
    // An answer as the route logql of the sink gives it (LogqlLogs of @mark1russell7/otel-sink)
    const view = { timeMs: NOW, service: "api", severity: 17, body: "boom", traceId: null, spanId: null, attributes: {}, eventName: null };
    const answer = { kind: "logs", records: [view, { body: "no time" }] };
    expect(readLogqlLogs(answer)).toEqual({ kind: "logs", rows: [{ timeMs: NOW, service: "api", severity: 17, body: "boom", traceId: null, spanId: null, attributes: {}, resource: null, scope: null }] });
    expect(readLogql(answer)).toEqual(readLogqlLogs(answer));
    expect(readLogqlLogs({ kind: "logs" }).rows).toEqual([]);
  });

  it("reads the series of a metric query, and skips a series with no labels and a point that is not a point", () => {
    // An answer as the route logql of the sink gives it (LogqlSeries of @mark1russell7/otel-sink)
    const answer = {
      kind: "series",
      stepMs: 60_000,
      truncated: true,
      series: [
        { labels: { service: "api", level: 3 }, points: [{ timeMs: NOW, value: 2 }, { timeMs: NOW - 60_000, value: 1.5 }, { timeMs: NOW, value: "x" }, 4] },
        { points: [{ timeMs: NOW, value: 1 }] },
        { labels: {}, points: "none" },
        "nope",
      ],
    };
    expect(readLogqlSeries(answer)).toEqual({
      kind: "series",
      stepMs: 60_000,
      truncated: true,
      series: [
        { labels: { service: "api" }, points: [{ timeMs: NOW - 60_000, value: 1.5 }, { timeMs: NOW, value: 2 }] },
        { labels: {}, points: [] },
      ],
    });
    expect(readLogql(answer)).toEqual(readLogqlSeries(answer));
    expect(readLogqlSeries({ kind: "series" })).toEqual({ kind: "series", stepMs: 0, series: [], truncated: false });
  });

  it("gives undefined for an answer of another kind", () => {
    for (const answer of [{ kind: "matrix" }, [], "logs", null, { problems: ["bad"] }]) expect(readLogql(answer)).toBeUndefined();
  });

  it("names a series with its sorted labels, and puts the points of all series on one time axis", () => {
    expect(seriesName({ service: "api", level: "error" })).toBe('{level="error", service="api"}');
    expect(seriesName({})).toBe("{}");
    const table = seriesTable([
      { labels: { a: "1" }, points: [{ timeMs: 10, value: 1 }, { timeMs: 30, value: 3 }] },
      { labels: { a: "2" }, points: [{ timeMs: 20, value: 2 }] },
    ]);
    expect(table).toEqual({ times: [10, 20, 30], values: [[1, null, 3], [null, 2, null]] });
  });

  it("reads the series of a LogQL metric query with the decoder of each answer of series", () => {
    const answer = { kind: "series", stepMs: 1000, truncated: false, series: [{ labels: { service: "api" }, points: [{ timeMs: NOW, value: 2 }] }] };
    expect(readLogqlSeries).toBe(readSeries);
    expect(readSeries(answer)).toEqual(answer);
  });

  it("gives the text of a value: a whole number as it is, other numbers with 3 digits", () => {
    expect([3, 52_428_800, -4, 0].map(valueText)).toEqual(["3", "52428800", "-4", "0"]);
    expect([1.5, 0.123456, 1234.5, -0.5, 0.019].map(valueText)).toEqual(["1.5", "0.123", "1230", "-0.5", "0.019"]);
  });
});

describe("the values of a series", () => {
  it("gives the smallest, the largest and the last value, and nothing for a series with no points", () => {
    const points = [3, -2, 7, 1].map((value, i) => ({ timeMs: i * 1000, value }));
    expect(seriesStats(points)).toEqual({ min: -2, max: 7, last: 1 });
    expect(seriesStats([{ timeMs: 0, value: 5 }])).toEqual({ min: 5, max: 5, last: 5 });
    expect(seriesStats([])).toBeUndefined();
  });

  it("reads a long series with no limit of the call stack", () => {
    const points = Array.from({ length: 300_000 }, (_, i) => ({ timeMs: i, value: i % 1000 }));
    expect(seriesStats(points)).toEqual({ min: 0, max: 999, last: 999 });
  });
});

describe("sample LogQL", () => {
  const range = rangeOf("1h", NOW);
  const run = async (query: string, service?: string): Promise<unknown> => sampleQuery(NOW)("logql", logqlParams({ range, query, service }));

  it("runs a log query with a selector and line filters", async () => {
    const result = readLogql(await run('{service="checkout"} |= "503"'));
    expect(result?.kind).toBe("logs");
    const rows = result?.kind === "logs" ? result.rows : [];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.service === "checkout" && r.body.includes("503"))).toBe(true);
    const none = readLogql(await run('{service=~".+"} != "GET" |~ "^GET"'));
    expect(none?.kind === "logs" ? none.rows : undefined).toEqual([]);
  });

  it("runs label filters of the service and of an attribute, with a dot as an _ in the label name", async () => {
    const rowsOf = async (query: string): Promise<readonly LogRow[]> => {
      const result = readLogql(await run(query));
      return result?.kind === "logs" ? result.rows : [];
    };
    const kept = await rowsOf('{service=~".+"} | code_function="handler1" | service!="gateway"');
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((r) => r.attributes["code.function"] === "handler1" && r.service !== "gateway")).toBe(true);
    const out = await rowsOf('{service="checkout"} | code_function!~"handler[01]"');
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((r) => r.attributes["code.function"] === "handler2" || r.attributes["code.function"] === "handler3")).toBe(true);
  });

  it("runs a metric query: one series of each service with sum by (service), and one series with sum", async () => {
    const by = readLogql(await run('sum by (service) (count_over_time({service=~".+"}[5m]))'));
    expect(by?.kind).toBe("series");
    const series = by?.kind === "series" ? by.series : [];
    expect(series.map((s) => s.labels)).toEqual([{ service: "checkout" }, { service: "gateway" }, { service: "inventory" }]);
    expect(series.every((s) => s.points.length > 50 && s.points.some((p) => p.value > 0))).toBe(true);
    const all = readLogql(await run('sum (count_over_time({service="gateway"} |= "slow" [1m]))'));
    expect(all?.kind === "series" ? all.series.map((s) => s.labels) : undefined).toEqual([{}]);
  });

  it("runs each example query of the box", async () => {
    for (const example of LOGQL_EXAMPLES) expect(readLogql(await run(example.query))).toBeDefined();
  });

  it("refuses a query out of its subset with a 400 answer that gives the position and says that the demo has no sink", async () => {
    const query = '{service="checkout"} |= "503" | line_format "{{.body}}"';
    const error: unknown = await run(query).catch((e: unknown) => e);
    expect(positionOf(error)).toBe(query.indexOf("| line_format"));
    expect(problemOf(error)).toMatch(/^The demo has no sink\./);
    expect(positionOf(await run("topk(3, x)").catch((e: unknown) => e))).toBe(0);
    expect(positionOf(await run('{service=~"("}').catch((e: unknown) => e))).toBe(10);
    const numeric = '{service="checkout"} | code_function == "handler0"';
    expect(positionOf(await run(numeric).catch((e: unknown) => e))).toBe(numeric.indexOf("| code_function"));
    const empty: unknown = await run("  ").catch((e: unknown) => e);
    expect([problemOf(empty), positionOf(empty)]).toEqual(["query must be a LogQL query of 1 to 4096 characters", undefined]);
  });
});
