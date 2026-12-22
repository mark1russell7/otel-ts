import { gzipSync } from "node:zlib";
import { embeddedProcess, lint, localDev } from "@mark1russell7/service";
import type { Rule, Scenario } from "@mark1russell7/service";
import { describe, expect, it } from "vitest";
import { freePort, logs, metrics, traceId, traces } from "./fixtures.test-util.ts";
import { DEFAULT_RETENTION, MAX_BODY_BYTES, PROFILES, PRUNE_BUDGET_MS, declare } from "./index.ts";

const s = (value: number) => ({ value, unit: "s" });

// The caller of lint() gives the rules of the ordering law, as data. These are the drain rules O10 and O16, as @mark1russell7/kind gives them.
const O10: Rule = {
  id: "O10",
  rule: "the preStop sleep plus the shutdown of the process fits in the grace period",
  expr: {
    lhs: {
      terms: [
        { knob: "prestop_sleep", coef: 1, at: "pod" },
        { knob: "process_drain_time", coef: 1, at: "process" },
      ],
    },
    op: "<=",
    rhs: { terms: [{ knob: "termination_grace", coef: 1, at: "pod" }] },
  },
};
const O16: Rule = {
  id: "O16",
  rule: "the cooperative window is shorter than the drain, which is shorter than the grace less the preStop sleep",
  expr: {
    lhs: { terms: [{ knob: "cooperative_window", coef: 1, at: "process" }] },
    op: "<",
    rhs: { terms: [{ knob: "process_drain_time", coef: 1, at: "process" }] },
  },
  expr_more: [
    {
      lhs: { terms: [{ knob: "process_drain_time", coef: 1, at: "process" }] },
      op: "<",
      rhs: {
        terms: [
          { knob: "termination_grace", coef: 1, at: "pod" },
          { knob: "prestop_sleep", coef: -1, at: "pod" },
        ],
      },
    },
  ],
};

// A pod with the default grace of Kubernetes (30 s) and no preStop hook
const POD: Scenario = {
  platform: { "termination_grace@pod": s(30), "prestop_sleep@pod": s(0) },
  probes: { readiness: s(30), liveness: s(30) },
};

describe("the declaration of the service", () => {
  for (const [name, profile] of Object.entries(PROFILES)) {
    it(`passes describe() and lint() with the profile ${name}`, () => {
      // describe() throws when the declaration lacks a policy, the startup budget, the phases or the effect of a second signal
      const description = declare({ port: 0, probePort: 0, profile, path: ":memory:" }).describe();
      expect(description.transports.map((transport) => [transport.kind, transport.name])).toEqual([
        ["server", "http"],
        ["worker", "retention"],
        ["worker", "shape-check"],
      ]);
      // each rule holds, and no field of the declaration is missing (a "depends" finding of the rule "declaration")
      const findings = lint(description, POD, [O10, O16]);
      expect(findings.map((finding) => [finding.rule, finding.verdict])).toEqual([
        ["O10", "holds"],
        ["O16", "holds"],
        // the bound of a unit of each worker (retention, then shape-check), then the close bound of each, against the caps of the phases (BOUND_RULES)
        ["unit-bound", "holds"],
        ["unit-bound", "holds"],
        ["close-bound", "holds"],
        ["close-bound", "holds"],
      ]);
    });
  }
});

describe("the time budget of a prune", () => {
  it("refuses a budget that is not a finite number above 0", () => {
    for (const pruneBudgetMs of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => declare({ port: 0, probePort: 0, profile: localDev, path: ":memory:", pruneBudgetMs })).toThrow(RangeError);
    }
    expect(() => declare({ port: 0, probePort: 0, profile: localDev, path: ":memory:", pruneBudgetMs: PRUNE_BUDGET_MS })).not.toThrow();
  });
});

describe("the lifecycle of the service", () => {
  it("takes OTLP JSON, answers the queries and the probes, and exits 0 after the shutdown", async () => {
    const port = await freePort();
    const probePort = await freePort();
    const now = Date.UTC(2026, 10, 26, 12);
    // embeddedProcess() adds no signal handler and does not end the process of the test
    const rules = { ...DEFAULT_RETENTION, events: [{ pattern: "alerts.uptime.*", maxAgeMs: 30 * 24 * 3_600_000, maxBytes: 1_000_000 }] };
    const slos = [
      {
        id: "a-up",
        service: "api",
        objective: 0.999,
        windowMs: 7 * 24 * 3_600_000,
        indicator: { kind: "flips" as const, event: "alerts.uptime.flip", subject: { key: "alerts.check", value: "a" }, state: { key: "alerts.uptime.state", up: "up" } },
      },
    ];
    const identity = { version: "9.9.9", pid: 4242, startedAt: "2026-12-06T20:09:01.211Z" };
    const life = await declare({ port, probePort, profile: localDev, path: ":memory:", rules, slos, now: () => now, identity }).run({ process: embeddedProcess() });
    const url = (path: string) => `http://127.0.0.1:${port}${path}`;
    const post = (path: string, body: string | Uint8Array, headers: Record<string, string> = { "content-type": "application/json" }) =>
      fetch(url(path), { method: "POST", headers, body });
    try {
      const spans = traces([
        { trace: 1, span: 1, startMs: now - 1000, durationMs: 250, name: "GET /slow" },
        { trace: 1, span: 2, parent: 1, startMs: now - 990, durationMs: 40, error: true, name: "SELECT" },
      ]);
      const sent = await post("/v1/traces", JSON.stringify(spans));
      expect(sent.status).toBe(200);
      expect(await sent.json()).toEqual({});
      const zipped = await post("/v1/logs", gzipSync(JSON.stringify(logs([{ timeMs: now - 980, severity: 17, body: "the query failed", trace: 1 }]))), {
        "content-type": "application/json; charset=utf-8",
        "content-encoding": "gzip",
      });
      expect(zipped.status).toBe(200);
      expect((await post("/v1/metrics", JSON.stringify(metrics(now)))).status).toBe(200);
      const flips = logs([
        { timeMs: now - 900, severity: 9, body: "a down", eventName: "alerts.uptime.flip", attributes: { "alerts.check": "a", "alerts.uptime.state": "down" } },
        { timeMs: now - 800, severity: 9, body: "a up", eventName: "alerts.uptime.flip", attributes: { "alerts.check": "a", "alerts.uptime.state": "up" } },
      ]);
      expect((await post("/v1/logs", JSON.stringify(flips))).status).toBe(200);
      const last = (await (await fetch(url("/api/events?name=alerts.uptime.*&distinct=alerts.check"))).json()) as { body: string; eventName: string }[];
      expect(last.map((event) => [event.body, event.eventName])).toEqual([["a up", "alerts.uptime.flip"]]);
      expect((await fetch(url("/api/events"))).status).toBe(400);
      expect((await fetch(url("/api/events?name=a*b"))).status).toBe(400);
      // The SLO of the check a: 100 ms down from the first flip, 900 ms before now. The store has no state before it.
      const budgets = (await (await fetch(url("/api/slo"))).json()) as { id: string; bad: number; total: number; complete: boolean }[];
      expect(budgets.map((view) => [view.id, view.bad, view.total, view.complete])).toEqual([["a-up", 100, 900, false]]);

      const slow = (await (await fetch(url("/api/slowest?limit=1"))).json()) as { name: string; durationMs: number }[];
      expect(slow.map((span) => [span.name, span.durationMs])).toEqual([["GET /slow", 250]]);
      const failed = (await (await fetch(url("/api/errors"))).json()) as { spans: { name: string }[]; logs: { body: string }[] };
      expect([failed.spans.map((span) => span.name), failed.logs.map((log) => log.body)]).toEqual([["SELECT"], ["the query failed"]]);
      // The person filter of the errors and of the trace search: no record is of the person "nobody", and a long person gets 400
      expect(await (await fetch(url("/api/errors?enduser=nobody"))).json()).toEqual({ spans: [], logs: [] });
      expect(await (await fetch(url("/api/traces?enduser=nobody"))).json()).toEqual([]);
      expect((await (await fetch(url("/api/traces?status=2"))).json()) as unknown[]).toHaveLength(1);
      expect((await fetch(url(`/api/errors?enduser=${"x".repeat(300)}`))).status).toBe(400);
      expect((await fetch(url(`/api/traces?enduser=${"x".repeat(300)}`))).status).toBe(400);
      const one = (await (await fetch(url(`/api/trace?id=${traceId(1)}`))).json()) as { spans: unknown[]; logs: unknown[] };
      expect([one.spans.length, one.logs.length]).toEqual([2, 1]);
      const stats = (await (await fetch(url("/api/stats"))).json()) as { sizes: { events: Record<string, { rows: number }> } & Record<string, { rows: number }> };
      const { events, ...signals } = stats.sizes;
      expect(Object.fromEntries(Object.entries(signals).map(([signal, size]) => [signal, size.rows]))).toEqual({ spans: 2, logs: 1, points: 2, profiles: 0 });
      expect(events["alerts.uptime.*"]?.rows).toBe(2);
      const read = (await (await fetch(url("/api/metrics"))).json()) as { readings: { series: string; value: number }[]; errors: number };
      const values = new Map(read.readings.map((reading) => [reading.series, reading.value]));
      expect([read.errors, values.get('otel_sink.store.rows{otel_sink.signal="spans"}'), values.get('otel_sink.store.rows{otel_sink.retention.rule="alerts.uptime.*",otel_sink.signal="events"}')]).toEqual([0, 2, 2]);
      // One service, with the end of its newest span: the span GET /slow ends 750 ms before now.
      const rows = (await (await fetch(url("/api/services"))).json()) as { service: string; spans: number; lastMs: number }[];
      expect(rows.map((row) => [row.service, row.spans, row.lastMs])).toEqual([["api", 2, now - 750]]);
      // The record of the checks of the shape: one run at most, because the worker checks at its start, and no loss
      const shape = (await (await fetch(url("/api/trace-shape/ratchet"))).json()) as { runs: number; losses: unknown[] };
      expect([shape.runs <= 1, shape.losses]).toEqual([true, []]);
      const sums = (await (await fetch(url("/api/points?name=requests"))).json()) as { metric: string; service: string; value: number }[];
      expect(sums.map((point) => [point.metric, point.service, point.value])).toEqual([["requests", "api", 7]]);
      expect((await fetch(url("/api/points"))).status).toBe(400);
      // LogQL: a log query gives records, a metric query gives series, and a query that the sink cannot run gets 400 with its position
      const logql = (query: string, more = "") => fetch(url(`/api/logql?query=${encodeURIComponent(query)}${more}`));
      const found = (await (await logql('{service="api"} |= "query"')).json()) as { kind: string; records: { body: string }[] };
      expect([found.kind, found.records.map((record) => record.body)]).toEqual(["logs", ["the query failed"]]);
      const counted = (await (await logql('sum(count_over_time({service="api"}[1h]))', `&since=${now - 1000}&step=1000`)).json()) as {
        kind: string;
        series: { labels: object; points: { timeMs: number; value: number }[] }[];
      };
      expect([counted.kind, counted.series]).toEqual(["series", [{ labels: {}, points: [{ timeMs: now, value: 3 }] }]]);
      const refused = await logql('{service="api"} | line_format "x"');
      expect([refused.status, ((await refused.json()) as { position: number }).position]).toEqual([400, 18]);
      expect((await logql("")).status).toBe(400);
      // PromQL: a query gives series of the points, and a query that the sink cannot run gets 400 with its position
      const promql = (query: string, more = "") => fetch(url(`/api/promql?query=${encodeURIComponent(query)}${more}`));
      const summed = (await (await promql('sum by (route) (requests{service="api"}) * 2', `&since=${now - 1000}&step=1000`)).json()) as {
        kind: string;
        series: { labels: object; points: { timeMs: number; value: number }[] }[];
      };
      expect([summed.kind, summed.series]).toEqual(["series", [{ labels: { route: "/" }, points: [{ timeMs: now, value: 14 }] }]]);
      const instant = (await (await promql("histogram_quantile(0.5, duration_bucket)", `&time=${now}`)).json()) as { stepMs: number; series: { points: { value: number }[] }[] };
      expect([instant.stepMs, instant.series.length, instant.series[0]?.points.length]).toEqual([0, 1, 1]);
      expect(instant.series[0]?.points[0]?.value).toBeCloseTo(0.1 + 0.9 * (0.5 / 2), 12);
      const unsupported = await promql("topk(1, requests)");
      expect([unsupported.status, ((await unsupported.json()) as { position: number }).position]).toEqual([400, 0]);
      expect((await promql("")).status).toBe(400);
      expect((await promql("requests", "&step=0")).status).toBe(400);
      // TraceQL: a query gives the traces with their span sets, a hidden service is not in the answer, and a query that
      // the sink cannot run gets 400 with its position
      const traceqlOf = (query: string, more = "") => fetch(url(`/api/traceql?query=${encodeURIComponent(query)}${more}`));
      const sets = (await (await traceqlOf("{ status = error } | select(span.http.response.status_code)")).json()) as {
        traces: { traceId: string; matched: number; spanSet: { name: string; selected: object }[] }[];
        complete: boolean;
      };
      expect([sets.complete, sets.traces.map((view) => [view.traceId, view.matched, view.spanSet.map((span) => [span.name, span.selected])])]).toEqual([
        true,
        [[traceId(1), 1, [["SELECT", { "span.http.response.status_code": 500 }]]]],
      ]);
      const guest = (await (await traceqlOf('{ name = "SELECT" }', "&hidden=api")).json()) as { traces: unknown[] };
      expect(guest.traces).toEqual([]);
      const badSet = await traceqlOf("{ status > error }");
      expect([badSet.status, ((await badSet.json()) as { position: number }).position]).toEqual([400, 11]);
      expect((await traceqlOf("")).status).toBe(400);
      expect((await traceqlOf("{ }", "&spans=0")).status).toBe(400);

      // the refusals: a type that is not OTLP, a body past the limit, a body that is not OTLP, and bad parameters
      const other = await post("/v1/traces", new Uint8Array([1, 2, 3]), { "content-type": "text/plain" });
      expect(other.status).toBe(415);
      expect(((await other.json()) as { error: string }).error).toMatch(/OTEL_EXPORTER_OTLP_PROTOCOL=http\/protobuf or http\/json/);
      expect((await post("/v1/traces", new Uint8Array(MAX_BODY_BYTES + 1))).status).toBe(413);
      expect((await post("/v1/traces", "{")).status).toBe(400);
      expect((await post("/v1/traces", JSON.stringify({ resourceSpans: 7 }))).status).toBe(400);
      expect((await fetch(url("/api/slowest?limit=0"))).status).toBe(400);
      expect((await fetch(url("/api/trace?id=nothex"))).status).toBe(400);
      expect((await fetch(url("/nothing"))).status).toBe(404);
      expect(await (await fetch(url("/api/health"))).json()).toEqual(identity);
      expect((await fetch(`http://127.0.0.1:${probePort}/readiness`)).status).toBe(200);
    } finally {
      await life.shutdown("the test ended");
    }
    expect(await life.done).toBe(0);
    expect(life.errors).toEqual([]);
  });

  it("keeps the discovery dependency connected while the sink runs, and closes it last in the shutdown", async () => {
    // A bug class: run() resolves when the startup ends. otel-sink 0.3.0 removed its discovery file after run(), thus at once.
    const events: string[] = [];
    const discovery = { connect: () => void events.push("connect"), close: () => void events.push("close") };
    const life = await declare({ port: await freePort(), probePort: await freePort(), profile: localDev, path: ":memory:", discovery }).run({
      process: embeddedProcess(),
    });
    expect([life.state, events]).toEqual(["running", ["connect"]]);
    await life.shutdown("the test ended");
    expect(await life.done).toBe(0);
    expect(events).toEqual(["connect", "close"]);
  });
});
