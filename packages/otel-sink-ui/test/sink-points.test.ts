/**
 * The newest points of a metric against a sink: the parameters of the view run on the route `points` of the sink, and
 * the decoder of the view reads the full record of each point: its value, its histogram, its attributes, its resource
 * and its scope. A point of an old store row has no resource and no scope. The sample gives the same shape.
 */
import { afterEach, describe, expect, it } from "vitest";
import { pointParams, readPoints } from "../src/metrics.ts";
import { sampleQuery } from "../src/sample.ts";
import { pointWindowOf } from "../../otel-sink/src/api.ts";
import { pointRows, type KeyValue, type MetricsExport } from "../../otel-sink/src/otlp.ts";
import { points } from "../../otel-sink/src/query.ts";
import { openStore, type Store } from "../../otel-sink/src/store.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const RANGE = { fromMs: NOW - 3_600_000, toMs: NOW };

const nanos = (ms: number): string => String(BigInt(Math.round(ms * 1e6)));
const kv = (attributes: Record<string, string | number>): KeyValue[] =>
  Object.entries(attributes).map(([key, value]) => ({ key, value: typeof value === "number" ? { intValue: String(value) } : { stringValue: value } }));

const API = { "service.name": "api", "service.version": "1.4.2", "host.name": "build-7", "process.pid": 4242 };
const SCOPE = { name: "@opentelemetry/instrumentation-http", version: "0.301.2" };

/** The export: a sum and a histogram of api with its resource and scope, and a sum of a service with no scope */
const EXPORT: MetricsExport = {
  resourceMetrics: [
    {
      resource: { attributes: kv(API) },
      scopeMetrics: [
        {
          scope: SCOPE,
          metrics: [
            { name: "http.server.requests", sum: { dataPoints: [{ timeUnixNano: nanos(NOW - 2000), asInt: "3", attributes: kv({ "http.route": "/cart" }) }] } },
            { name: "http.server.duration", histogram: { dataPoints: [{ timeUnixNano: nanos(NOW - 1000), count: "4", sum: 0.25, explicitBounds: [0.1], bucketCounts: ["3", "1"] }] } },
          ],
        },
      ],
    },
    {
      resource: { attributes: kv({ "service.name": "worker" }) },
      scopeMetrics: [{ metrics: [{ name: "http.server.requests", sum: { dataPoints: [{ timeUnixNano: nanos(NOW - 3000), asDouble: 1.5 }] } }] }],
    },
  ],
};

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** This function asks the sink for the points of a metric with the query string of the view, as the receiver reads it */
const sinkPoints = (store: Store, metric: string, service = ""): unknown => {
  const search = new URLSearchParams(Object.entries(pointParams(metric, RANGE, service)).map(([k, v]) => [k, String(v)]));
  // The receiver answers JSON: a round trip gives the answer that the view gets.
  return JSON.parse(JSON.stringify(points(store.db, pointWindowOf(`/api/points?${search}`, NOW))));
};

const storeOf = (): Store => {
  const store = openStore(":memory:");
  stores.push(store);
  store.insert({ points: pointRows(EXPORT) });
  return store;
};

describe("the newest points of a metric, from a sink", () => {
  it("reads the value, the attributes, the resource and the scope of each point, the newest first", () => {
    const read = readPoints(sinkPoints(storeOf(), "http.server.requests"));
    expect(read.map((p) => [p.service, p.value, p.histogram, p.attributes, p.resource?.["host.name"] ?? null, p.scope])).toEqual([
      ["api", 3, null, { "http.route": "/cart" }, "build-7", SCOPE],
      ["worker", 1.5, null, {}, null, null],
    ]);
    // The resource of the worker has only service.name: the sink keeps it, so the view has a resource.
    expect(read[1]?.resource).toEqual({ "service.name": "worker" });
  });

  it("reads the count and the buckets of a histogram point, and its sum as the value", () => {
    const [point] = readPoints(sinkPoints(storeOf(), "http.server.duration"));
    expect([point?.metric, point?.value, point?.histogram, point?.resource?.["process.pid"], point?.scope?.name]).toEqual([
      "http.server.duration",
      0.25,
      { count: 4, explicitBounds: [0.1], bucketCounts: [3, 1] },
      4242,
      SCOPE.name,
    ]);
  });

  it("filters by service, and a name with a GLOB character matches only itself", () => {
    const store = storeOf();
    expect(readPoints(sinkPoints(store, "http.server.requests", "worker")).map((p) => p.service)).toEqual(["worker"]);
    expect(readPoints(sinkPoints(store, "http.server.request?"))).toEqual([]);
  });

  it("reads an old row with no resource and no scope as null", () => {
    const store = storeOf();
    store.db.exec("UPDATE points SET resource_id = NULL, scope_id = NULL");
    const read = readPoints(sinkPoints(store, "http.server.requests"));
    expect(read.map((p) => [p.resource, p.scope])).toEqual([
      [null, null],
      [null, null],
    ]);
  });

  it("gets the same shape from the sample: each field of a sample point is a field of a sink point", async () => {
    const [fromSample] = readPoints(await sampleQuery(NOW)("points", pointParams("nodejs.eventloop.utilization", RANGE)));
    const [fromSink] = readPoints(sinkPoints(storeOf(), "http.server.requests"));
    expect(Object.keys(fromSample ?? {}).sort()).toEqual(Object.keys(fromSink ?? {}).sort());
  });
});
