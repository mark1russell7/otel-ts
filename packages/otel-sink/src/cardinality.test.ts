import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { context, SeverityNumber } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cardinality, type CardinalityView, type SeriesBudget, seriesBudgetProblems, seriesOverruns } from "./cardinality.ts";
import { COVERAGE_CHECK_ATTRIBUTES, COVERAGE_CHECK_SPAN, type CoverageCheck, coverageCheck } from "./coverage-check.ts";
import { coverageGateOf, coverageGateProblems } from "./coverage-floor.ts";
import { freePort } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { SINK_METRICS, sinkMetrics } from "./metrics.ts";
import type { PointRow } from "./otlp.ts";
import { openStore, type Store } from "./store.ts";

const NOW = Date.UTC(2026, 11, 6, 12);

const undo: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

/** The points of one metric: `series` sets of attributes, each with `times` points before the time NOW */
const pointsOf = (service: string, metric: string, series: number, times = 1): PointRow[] =>
  Array.from({ length: series * times }, (_, i) => ({
    timeNs: BigInt(NOW - 1000 - i) * 1_000_000n,
    service,
    metric,
    attributes: JSON.stringify({ route: `/r${i % series}` }),
    value: 1,
    histogram: null,
  }));

const storeOf = (...points: PointRow[]): Store => {
  const opened = openStore(":memory:");
  undo.push(() => opened.close());
  opened.insert({ points });
  return opened;
};

describe("cardinality", () => {
  it("counts the sets of attributes of each metric of each service, the most series first", () => {
    const { db } = storeOf(...pointsOf("api", "calls", 3, 4), ...pointsOf("api", "size", 1, 2), ...pointsOf("web", "calls", 5));
    const window = { sinceMs: NOW - 60_000, limit: 10 };
    const rows = [
      { service: "web", metric: "calls", series: 5, points: 5 },
      { service: "api", metric: "calls", series: 3, points: 12 },
      { service: "api", metric: "size", series: 1, points: 2 },
    ];
    expect(cardinality(db, window)).toEqual(rows);
    expect(cardinality(db, { ...window, limit: 1 })).toEqual(rows.slice(0, 1));
    expect(cardinality(db, { ...window, service: "api" })).toEqual(rows.slice(1));
    expect(cardinality(db, { ...window, sinceMs: NOW })).toEqual([]);
  });
});

describe("the budgets of the series", () => {
  const row = (service: string, metric: string, series: number): CardinalityView => ({ service, metric, series, points: series });

  it("holds at the budget and breaks with one more series", () => {
    expect(seriesOverruns([row("api", "calls", 3)], [{ series: 3 }])).toEqual([]);
    expect(seriesOverruns([row("api", "calls", 4)], [{ series: 3 }])).toEqual([{ ...row("api", "calls", 4), budget: { series: 3 } }]);
    expect(seriesOverruns([row("api", "calls", 4)], [{ metric: "size", series: 0 }])).toEqual([]);
  });

  // The oracle tries the four forms of a budget one after the other, from the most exact form.
  const name = fc.constantFrom("a", "b");
  const budget: fc.Arbitrary<SeriesBudget> = fc.record({ metric: name, service: name, series: fc.nat(5) }, { requiredKeys: ["series"] });
  it("uses the most exact budget of each metric, in each order of the budgets", () => {
    const rowsOf = fc.array(fc.record({ service: name, metric: name, series: fc.nat(6) }));
    const budgetsOf = fc.uniqueArray(budget, { selector: (b) => `${b.metric}|${b.service}` });
    fc.assert(
      fc.property(rowsOf, budgetsOf, (rows, budgets) => {
        const over = rows.filter(({ service, metric, series }) => {
          const of = (m: string | undefined, s: string | undefined) => budgets.find((b) => b.metric === m && b.service === s);
          const held = of(metric, service) ?? of(metric, undefined) ?? of(undefined, service) ?? of(undefined, undefined);
          return held !== undefined && series > held.series;
        });
        expect(seriesOverruns(rows.map((r) => ({ ...r, points: 1 })), budgets).map(({ service, metric, series }) => ({ service, metric, series }))).toEqual(over);
      }),
    );
  });

  it("names each problem, and a gate can have budgets and no floor", () => {
    expect(seriesBudgetProblems(3)).toEqual(["budgets must be a list"]);
    expect(seriesBudgetProblems([3, { metric: "", service: 1, series: 0.5 }, { series: 1 }, { series: 2 }])).toEqual([
      "budget 0 must be an object",
      "budget 1: metric must be a text",
      "budget 1: service must be a text",
      "budget 1: series must be a whole number from 0",
      "budget 3: another budget names the same metric and service",
    ]);
    expect(coverageGateOf(`{"floors":[],"budgets":[{"series":100}]}`)).toEqual({ floors: [], budgets: [{ series: 100 }] });
    expect(coverageGateProblems({ floors: [], budgets: [] })).toEqual(["floors or budgets must have one entry or more"]);
    expect(coverageGateProblems({ floors: [], budgets: [{ series: -1 }] })).toEqual(["budget 0: series must be a whole number from 0"]);
  });
});

describe("the check of the budgets", () => {
  const gate = { floors: [], budgets: [{ series: 2 }, { metric: "size", series: 9 }] };

  it("gives each overrun, one WARN log record for it in the trace of the check, and the metric of the count", async () => {
    const manager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(manager);
    const capture = captureTelemetry();
    const unregister = capture.register();
    undo.push(async () => {
      unregister();
      await capture.shutdown();
      context.disable();
      manager.disable();
    });
    const opened = storeOf(...pointsOf("api", "calls", 3), ...pointsOf("api", "size", 5));
    const check = coverageCheck(opened.db, NOW, gate);
    expect(check.overruns).toEqual([{ service: "api", metric: "calls", series: 3, points: 3, budget: { series: 2 } }]);
    expect(check.breaks).toEqual([]);
    const a = COVERAGE_CHECK_ATTRIBUTES;
    const span = (await capture.spans()).find((candidate) => candidate.name === COVERAGE_CHECK_SPAN);
    expect(span?.attributes).toMatchObject({ [a.floors]: 0, [a.breaks]: 0, [a.overruns]: 1 });
    const records = await capture.logRecords();
    expect(records.map((record) => record.severityNumber)).toEqual([SeverityNumber.WARN]);
    expect(records[0]?.spanContext?.spanId).toBe(span?.spanContext().spanId);
    expect(records[0]?.attributes).toMatchObject({ [a.service]: "api", [a.metric]: "calls", [a.series]: 3, [a.budget]: 2 });
    const { readings } = await sinkMetrics(() => opened, () => NOW, undefined, () => check).readings(NOW);
    expect(readings.find(({ series }) => series === SINK_METRICS.cardinalityOverruns)?.value).toBe(1);
  });

  it("runs in the worker, and the routes give the overruns and the series of each metric", async () => {
    const port = await freePort();
    const onCoverageCheck = vi.fn<(check: CoverageCheck) => void>();
    const life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => NOW, coverage: { floors: [], budgets: [{ series: 0 }] }, coverageCheckEverySeconds: 0.05, onCoverageCheck }).run({ process: embeddedProcess() });
    undo.push(async () => {
      await life.shutdown("the test ended");
    });
    const url = `http://127.0.0.1:${String(port)}`;
    const point = { timeUnixNano: String(BigInt(NOW - 1000) * 1_000_000n), asDouble: 1, attributes: [] };
    const body = { resourceMetrics: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] }, scopeMetrics: [{ metrics: [{ name: "calls", gauge: { dataPoints: [point] } }] }] }] };
    await fetch(`${url}/v1/metrics`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await vi.waitFor(() => expect(onCoverageCheck.mock.lastCall?.[0].overruns).toHaveLength(1), { timeout: 5000 });
    const row = { service: "api", metric: "calls", series: 1, points: 1 };
    expect(await (await fetch(`${url}/api/cardinality?service=api`)).json()).toEqual([row]);
    expect(await (await fetch(`${url}/api/coverage/floors`)).json()).toMatchObject({ budgets: [{ series: 0 }], last: { overruns: [{ ...row, budget: { series: 0 } }] } });
    expect((await fetch(`${url}/api/cardinality?limit=0`)).status).toBe(400);
  });
});
