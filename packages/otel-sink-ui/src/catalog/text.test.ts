import { describe, expect, it } from "vitest";
import type { QueryRecord } from "../inspector.ts";
import type { SinkRoute } from "../model.ts";
import { sampleQuery } from "../sample.ts";
import { dataText, TEXT_ROWS, unreadableRows } from "./text.ts";

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const query = sampleQuery(NOW);

const queryRecord = async (route: SinkRoute, params: Record<string, string | number> = {}): Promise<QueryRecord> => ({
  id: 1,
  route,
  params,
  answeredMs: NOW,
  tookMs: 1,
  problem: undefined,
  answer: await query(route, { since: NOW - 3_600_000, until: NOW, limit: 100, ...params }),
});

describe("dataText", () => {
  it("says that there is no data before the first answer", () => {
    expect(dataText("logs", [])).toStrictEqual(["No data yet."]);
    expect(dataText("traces", [flameRecord()])).toStrictEqual(["No data yet."]);
  });

  it("lists the log records of a page, and tells how many more there are", async () => {
    const lines = dataText("logs", [await queryRecord("logs/page")]);
    expect(lines[0]).toMatch(/^\d+ log records$/);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.length).toBeLessThanOrEqual(TEXT_ROWS + 2);
  });

  it("lists the traces of a search and the spans of one trace", async () => {
    const search = dataText("traces", [await queryRecord("traces/page")]);
    expect(search[0]).toMatch(/^\d+ traces$/);
    expect(search[1]).toMatch(/spans/);
    const traces = (await queryRecord("traces/page")).answer as { traces: { traceId: string }[] };
    const first = traces.traces[0]?.traceId ?? "";
    const one = dataText("traces", [await queryRecord("trace", { id: first })]);
    expect(one[0]).toMatch(/^\d+ spans$/);
  });

  it("lists the series of a metric query and the top functions of a flame graph", async () => {
    const series = dataText("metrics", [await queryRecord("promql", { query: "max by (service) (nodejs_eventloop_delay_max)" })]);
    expect(series[0]).toMatch(/^\d+ series$/);
    const flame = dataText("profiles", [await queryRecord("flame")]);
    expect(flame[0]).toMatch(/profiles$/);
    expect(flame.length).toBeGreaterThan(1);
  });

  it("lists the alert rules with the state of each instance, and the edges of the service graph", async () => {
    const alerts = dataText("alerts", [await queryRecord("alerts")]);
    expect(alerts[0]).toBe("3 alert rules");
    expect(alerts[1]).toBe('Errors of checkout: alerting; service="checkout", team="core" alerting');
    const graph = dataText("traces", [await queryRecord("service-graph")]);
    expect(graph[0]).toMatch(/^[1-9]\d* services, [1-9]\d* edges$/);
    expect(graph[1]).toMatch(/^\S+ to \S+: \d+ calls, \d+ failed, p95 /);
  });

  it("gives the problem of a failed query, and reads the newest answer of the view only", async () => {
    const failed: QueryRecord = { ...(await queryRecord("logs/page")), problem: "the sink refused the query" };
    expect(dataText("logs", [failed])).toStrictEqual(["The query of the route logs/page failed: the sink refused the query"]);
    const other = await queryRecord("flame");
    expect(dataText("logs", [other])).toStrictEqual(["No data yet."]);
  });
});

/** An empty list of records that has a record of another view, for the check above. */
function flameRecord(): QueryRecord {
  return { id: 1, route: "flame", params: {}, answeredMs: 0, tookMs: 0, problem: undefined, answer: {} };
}

describe("unreadableRows", () => {
  it("counts the rows that the decoder of the route drops", () => {
    const good = { timeMs: NOW, service: "api", severity: 9, body: "a" };
    expect(unreadableRows("logs", [good, good])).toBe(0);
    expect(unreadableRows("logs", [good, { nothing: true }, 5])).toBe(2);
    expect(unreadableRows("logs/page", { logs: [good, "wrong"], total: 2, next: null })).toBe(1);
    expect(unreadableRows("traces/page", { traces: [{ traceId: 1 }], total: 1, next: null })).toBe(1);
  });

  it("counts the alert rules and the edges of the service graph that the views drop", async () => {
    expect(unreadableRows("alerts", await query("alerts", {}))).toBe(0);
    expect(unreadableRows("alerts", { rules: [{ rule: { id: "a" } }, { rule: {} }, 5] })).toBe(2);
    expect(unreadableRows("service-graph", await query("service-graph", { since: NOW - 3_600_000, until: NOW }))).toBe(0);
    expect(unreadableRows("service-graph", { nodes: [], edges: [{ client: "a" }] })).toBe(1);
  });

  it("counts an answer that has no readable form as one", () => {
    expect(unreadableRows("alerts", {})).toBe(1);
    expect(unreadableRows("alerts", { rules: [{ rule: { id: "a" }, instances: [{ instance: "1", state: "burning", sinceMs: 1 }] }, { rule: {} }] })).toBe(2);
    expect(unreadableRows("coverage/floors", { floors: [], last: { atMs: 1, limits: [{}] } })).toBe(1);
    expect(unreadableRows("coverage/floors", {})).toBe(1);
    expect(unreadableRows("service-graph", null)).toBe(1);
    expect(unreadableRows("promql", { kind: "matrix" })).toBe(1);
    expect(unreadableRows("flame", { root: 5 })).toBe(1);
    expect(unreadableRows("flame", { root: { name: "all", total: 3, self: 0, children: [] } })).toBe(0);
  });

  it("gives 0 for a route that no view reads, and never throws", () => {
    expect(unreadableRows("services", [{}, {}])).toBe(0);
    expect(unreadableRows("logs", undefined)).toBe(0);
    expect(unreadableRows("trace", null)).toBe(0);
  });
});
