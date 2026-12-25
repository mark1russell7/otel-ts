/** The tests of the resource attributes that are labels of a PromQL series: two computers with one service stay apart. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startCommand, stopCommand } from "../test/sink.test-util.ts";
import { ruleSeries, type AlertRule } from "./alerting.ts";
import { nanos, spanId, traceId } from "./fixtures.test-util.ts";
import { grafanaAnswer, type GrafanaRoute } from "./grafana.ts";
import { pointRows } from "./otlp.ts";
import { compilePromql, promql, promqlExemplars, type PromqlWindow } from "./promql.ts";
import { MAX_LIMIT } from "./query.ts";
import { resourceLabelNames, resourceLabelValues } from "./resource-label-lists.ts";
import { labelsOfResource, MAX_RESOURCE_LABELS, resourceLabelProblems, resourceLabelReader, resourceLabelsOf } from "./resource-labels.ts";
import { DEFAULT_RETENTION } from "./retention.ts";
import { openStore, type Store } from "./store.ts";

const NOW = Date.UTC(2026, 11, 20, 12);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WINDOW: PromqlWindow = { sinceMs: NOW - 60 * MINUTE, untilMs: NOW, limit: 100, query: "", timeMs: NOW };

/** An export of the service `api` on one computer: the free memory, and a counter of requests with an exemplar */
const exportOf = (host: string | null, timeMs: number, free: number, requests: number, attributes: Readonly<Record<string, string>> = {}, more: readonly { key: string; value: object }[] = []): Parameters<typeof pointRows>[0] => {
  const own = Object.entries(attributes).map(([key, value]) => ({ key, value: { stringValue: value } }));
  const exemplars = [{ timeUnixNano: nanos(timeMs), asDouble: 1, traceId: traceId(host === "a" ? 1 : 2), spanId: spanId(1) }];
  return {
    resourceMetrics: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }, ...(host === null ? [] : [{ key: "host.name", value: { stringValue: host } }]), ...more] },
        scopeMetrics: [
          {
            metrics: [
              { name: "memory.free", unit: "By", gauge: { dataPoints: [{ timeUnixNano: nanos(timeMs), asDouble: free, attributes: own }] } },
              { name: "requests", unit: "{request}", sum: { isMonotonic: true, aggregationTemporality: 2, dataPoints: [{ timeUnixNano: nanos(timeMs), asDouble: requests, attributes: own, exemplars }] } },
            ],
          },
        ],
      },
    ],
  };
};

const open: Store[] = [];
afterEach(() => {
  for (const store of open.splice(0)) store.close();
});

/** Computer `a` has 1000 requests and counts 60 more each minute. Computer `b` starts at 0 and also counts 60 each minute. */
const twoHosts = (resourceLabels?: readonly string[], ages: readonly number[] = [4, 3, 2, 1, 0]): Store => {
  const store = openStore(":memory:", { resourceLabels, rules: { ...DEFAULT_RETENTION, metrics: [{ pattern: "memory.*", maxAgeMs: 30 * DAY, maxBytes: 1024 * 1024 }] } });
  open.push(store);
  for (const age of ages) {
    const at = NOW - age * MINUTE;
    store.insert({ points: [...pointRows(exportOf("a", at - 1000, 100 + age, 1000 + (4 - age) * 60)), ...pointRows(exportOf("b", at - 500, 900 + age, (4 - age) * 60))] });
  }
  return store;
};

const ask = (store: Store, query: string): [string | undefined, number | undefined][] => promql(store.db, { ...WINDOW, query }, NOW).series.map((s) => [s.labels["host_name"], s.points[0]?.value]);

describe("the PromQL series of two computers with one service", () => {
  it("are one series with no setting, and one series for each computer with host.name", () => {
    // The newest point of the two computers is the only value: the reason for the setting
    expect(ask(twoHosts(), "memory_free")).toEqual([[undefined, 900]]);
    const apart = twoHosts(["host.name"]);
    expect(ask(apart, "memory_free")).toEqual([["a", 100], ["b", 900]]);
    expect(ask(apart, 'memory_free{host_name="a"}')).toEqual([["a", 100]]);
    expect(ask(apart, 'memory_free{host_name!="a"}')).toEqual([["b", 900]]);
    expect(ask(apart, "min by (host_name) (memory_free)")).toEqual([["a", 100], ["b", 900]]);
    expect(ask(apart, "sum by (service) (memory_free)")).toEqual([[undefined, 1000]]);
  });

  it("have a rate with no false reset of the counter", () => {
    const [together] = ask(twoHosts(), "increase(requests[5m])");
    expect(together?.[1]).toBeGreaterThan(1000);
    const apart = ask(twoHosts(["host.name"]), "increase(requests[5m])");
    expect(apart.map(([host]) => host)).toEqual(["a", "b"]);
    for (const [, value] of apart) expect(value).toBeLessThan(310);
  });

  it("stay apart after a metric rule of 30 days keeps their old points", () => {
    const store = twoHosts(["host.name"], [4, 3]);
    for (const [host, free] of [["a", 11], ["b", 22]] as const) store.insert({ points: pointRows(exportOf(host, NOW - 20 * DAY, free, 1)) });
    store.prune(NOW);
    const old = promql(store.db, { ...WINDOW, query: "memory_free", timeMs: NOW - 20 * DAY }, NOW);
    expect(old.series.map((s) => [s.labels["host_name"], s.points[0]?.value])).toEqual([["a", 11], ["b", 22]]);
  });

  it("give the label to the exemplars, to an alert rule and to the Grafana routes", () => {
    const store = twoHosts(["host.name"]);
    const marks = promqlExemplars(store.db, { ...WINDOW, query: "requests", timeMs: undefined }, NOW).series;
    expect(marks.map((s) => [s.labels["host_name"], new Set(s.exemplars.map((e) => e.traceId))])).toEqual([["a", new Set([traceId(1)])], ["b", new Set([traceId(2)])]]);

    const rule = { query: { language: "promql", text: "memory_free < 500", rangeMs: 10 * MINUTE, stepMs: MINUTE } } as unknown as AlertRule;
    expect(ruleSeries(store.db, rule, NOW).map((s) => s.labels["host_name"])).toEqual(["a"]);

    const grafana = (db: Store["db"], route: GrafanaRoute, path = "", query = ""): unknown => {
      const reply = grafanaAnswer(db, route, { params: new URLSearchParams(query), path, accept: "" }, NOW);
      return (JSON.parse(String(reply.body)) as { data: unknown }).data;
    };
    expect(grafana(store.db, "GET /api/v1/labels")).toEqual(["__name__", "host_name", "service"]);
    expect(grafana(store.db, "GET /api/v1/label/{name}/values", "host_name")).toEqual(["a", "b"]);
    expect(grafana(store.db, "GET /api/v1/series", "", "match[]=memory_free")).toHaveLength(2);
    const plain = twoHosts();
    expect(grafana(plain.db, "GET /api/v1/labels")).toEqual(["__name__", "service"]);
    expect(grafana(plain.db, "GET /api/v1/label/{name}/values", "host_name")).toEqual([]);
  });

  it("give each value one time and at most the limit, for a label with a new value for each process", () => {
    const store = openStore(":memory:", { resourceLabels: ["process.pid", "host.name", "up"] });
    open.push(store);
    store.insert({
      points: Array.from({ length: MAX_LIMIT + 5 }, (_, i) => pointRows(exportOf(i % 2 === 0 ? "a" : "b", NOW, 1, 1, {}, [{ key: "process.pid", value: { intValue: i } }, { key: "up", value: { boolValue: true } }]))).flat(),
    });
    const [from, to] = [BigInt(NOW - 60_000) * 1_000_000n, BigInt(NOW + 60_000) * 1_000_000n];
    expect(resourceLabelValues(store.db, "process_pid", from, to, MAX_LIMIT)).toHaveLength(MAX_LIMIT);
    expect(resourceLabelValues(store.db, "host_name", from, to, MAX_LIMIT).sort()).toEqual(["a", "b"]);
    expect(resourceLabelValues(store.db, "up", from, to, MAX_LIMIT)).toEqual(["true"]);
    expect(resourceLabelValues(store.db, "service", from, to, MAX_LIMIT)).toEqual([]);
    // The labels are up to 10, and a window can have millions of points: one query reads them one time.
    const prepare = vi.spyOn(store.db, "prepare");
    expect(resourceLabelNames(store.db, from, to)).toEqual(["process_pid", "host_name", "up"]);
    expect(prepare).toHaveBeenCalledTimes(1);
    prepare.mockRestore();
    expect(resourceLabelNames(store.db, 0n, 1n)).toEqual([]);
  });

  it("keep the attribute of a point, and have no label for a resource without the attribute", () => {
    const store = openStore(":memory:", { resourceLabels: ["host.name"] });
    open.push(store);
    store.insert({ points: [...pointRows(exportOf("a", NOW, 1, 1, { "host.name": "guest" })), ...pointRows(exportOf(null, NOW, 2, 1))] });
    expect(ask(store, "memory_free").sort((x, y) => Number(x[1]) - Number(y[1]))).toEqual([["guest", 1], [undefined, 2]]);
  });

  it("read no resource with no setting, and name the setting on the span of a query", async () => {
    const sql = (byResource: boolean): string => compilePromql("rate(requests[5m])", byResource).ctes.map((c) => c.sql).join("\n");
    expect(sql(false)).not.toMatch(/resource/);
    expect(sql(true)).toMatch(/FROM resources/);
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      ask(twoHosts(["host.name"]), "requests");
      ask(twoHosts(), "requests");
      const spans = (await capture.spans()).filter((span) => span.name === "promql points");
      expect(spans.map((span) => span.attributes["otel_sink.promql.resource_labels"])).toEqual([["host.name"], undefined]);
    } finally {
      await unregister();
    }
  });
});

describe("the list of the resource attributes", () => {
  it("comes from a text with commas", () => {
    expect(resourceLabelsOf(undefined)).toEqual([]);
    expect(resourceLabelsOf(" host.name, service.instance.id,,")).toEqual(["host.name", "service.instance.id"]);
  });

  it("refuses a name that a series has already, two equal names, a name with no label and a long list", () => {
    expect(resourceLabelProblems(["host.name", "service.instance.id"])).toEqual([]);
    expect(resourceLabelProblems(["service", "host.name", "host_name", "1st"])).toEqual([
      '"service" gives the label service, which each series has from its own columns',
      '"host.name" and "host_name" give the same label host_name',
      '"1st" gives no label name: start it with a letter or _',
    ]);
    expect(resourceLabelProblems(Array.from({ length: MAX_RESOURCE_LABELS + 1 }, (_, i) => `k${i}`))).toEqual(["at most 10 resource attributes can be labels: 11"]);
    expect(() => openStore(":memory:", { resourceLabels: ["le"] })).toThrow(/the resource labels have problems: "le"/);
  });

  it("gives the text of each value, and no label for an empty or a missing one", () => {
    const text = JSON.stringify({ "host.name": "a", "process.pid": 7, empty: "", none: null });
    expect(labelsOfResource(["host.name", "process.pid", "empty", "none", "toString"], text)).toEqual({ host_name: "a", process_pid: "7" });
    expect(labelsOfResource(["host.name"], null)).toEqual({});
    const read = resourceLabelReader(["host.name"]);
    expect(read(text)).toBe(read(text));
    for (let i = 0; i < 1001; i++) read(JSON.stringify({ "host.name": `h${i}` }));
    expect(read(text)).toEqual({ host_name: "a" });
  });
});

describe("the command", () => {
  it("takes the list from SINK_RESOURCE_LABELS", async () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-resource-labels-"));
    const sink = await startCommand(folder, { SINK_RESOURCE_LABELS: "host.name" });
    try {
      const url = (path: string): string => `http://127.0.0.1:${String(sink.port)}${path}`;
      const now = Date.now();
      for (const host of ["a", "b"]) {
        const sent = await fetch(url("/v1/metrics"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(exportOf(host, now, 1, 1)) });
        expect(sent.status).toBe(200);
      }
      const answer = (await (await fetch(url("/api/promql?query=memory_free"))).json()) as { series: { labels: Record<string, string> }[] };
      expect(answer.series.map((s) => s.labels["host_name"])).toEqual(["a", "b"]);
    } finally {
      await stopCommand(sink);
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);
});
