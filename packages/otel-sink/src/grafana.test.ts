/**
 * The contract tests of the query APIs of Loki, Prometheus and Tempo. Each answer of the sink must have the shape of the
 * documented example of its API (`test/fixtures/grafana`). A Tempo answer must also have no field that the example does
 * not have, because Grafana reads it as the protobuf JSON of `tempopb`, and that reader refuses an unknown field.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { trace as otelTrace } from "@opentelemetry/api";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freePort, logs, metrics, nanos, spanId, traceId, traces } from "./fixtures.test-util.ts";
import { durationMs, grafanaAnswer, grafanaRouteOf, lokiTimeMs, promTimeMs, vectorSum, type GrafanaReply, type GrafanaRoute } from "./grafana.ts";
import { logRows, pointRows, spanRows } from "./otlp.ts";
import { GRAFANA_ROUTES, QUERY_ROUTES } from "./routes.ts";
import { declare } from "./index.ts";
import { openStore, type Store } from "./store.ts";

const NOW = Date.UTC(2026, 11, 20, 12);
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "grafana");

/** A documented example: its source, its body, and `strict` when the answer must have no other field */
interface Fixture {
  readonly source: string;
  readonly strict?: boolean;
  readonly body: unknown;
}

const fixture = (name: string): Fixture => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as Fixture;

const kindOf = (value: unknown): string => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);

/**
 * This function gives the differences between the shape of an answer and the shape of a documented example. Each field
 * of the example must be in the answer with the same kind. Each item of an array of the answer must have the shape of
 * the first item of the example. The fields of an object with free keys (labels) are not compared. With `strict`, a
 * field of the answer that the example does not have is also a difference.
 */
const differences = (answer: unknown, example: unknown, strict: boolean, path = "$"): string[] => {
  if (kindOf(answer) !== kindOf(example)) return [`${path}: ${kindOf(answer)} is not ${kindOf(example)}`];
  if (Array.isArray(example) && Array.isArray(answer)) {
    if (example.length === 0) return [];
    // A tuple of mixed kinds, for example [seconds, "value"], compares each place.
    const tuple = example.length > 1 && new Set(example.map(kindOf)).size > 1;
    return answer.flatMap((item, i) => differences(item, tuple ? example[i] : example[0], strict, `${path}[${String(i)}]`));
  }
  if (kindOf(example) !== "object") return [];
  const free = /\.(stream|metric)$|\.data\[\d+\]$/.test(path) || path.endsWith(".stats");
  if (free) return [];
  const a = answer as Record<string, unknown>;
  const e = example as Record<string, unknown>;
  const missing = Object.keys(e)
    .filter((key) => !(key in a))
    .map((key) => `${path}.${key}: missing`);
  const extra = strict ? Object.keys(a).filter((key) => !(key in e)).map((key) => `${path}.${key}: not in the documented shape`) : [];
  return [...missing, ...extra, ...Object.keys(e).filter((key) => key in a).flatMap((key) => differences(a[key], e[key], strict, `${path}.${key}`))];
};

const expectShape = (reply: GrafanaReply, name: string): unknown => {
  expect(reply.status, String(reply.body)).toBe(200);
  const body = JSON.parse(String(reply.body)) as unknown;
  const example = fixture(name);
  expect(differences(body, example.body, example.strict === true)).toEqual([]);
  return body;
};

const params = (values: Record<string, string | readonly string[]>): URLSearchParams => {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) for (const one of typeof value === "string" ? [value] : value) out.append(key, one);
  return out;
};

let store: Store;

const ask = (route: GrafanaRoute, values: Record<string, string | readonly string[]> = {}, path = "", accept = ""): GrafanaReply =>
  grafanaAnswer(store.db, route, { params: params(values), path, accept }, NOW);

const seconds = (ms: number): string => String(ms / 1000);

beforeAll(() => {
  store = openStore(":memory:");
  store.insert({
    logs: logRows(
      logs([
        { timeMs: NOW - 60_000, severity: 9, body: "GET / 200", attributes: { "http.route": "/" } },
        { timeMs: NOW - 30_000, severity: 17, body: "GET /pay 500", trace: 0xa, attributes: { "http.route": "/pay" } },
      ]),
    ),
    points: [...pointRows(metrics(NOW - 120_000)), ...pointRows(metrics(NOW - 60_000))],
    spans: spanRows(
      traces([
        { trace: 0xa, span: 1, name: "GET /pay", startMs: NOW - 30_000, durationMs: 120, error: true, statusMessage: "card declined", resource: { "host.name": "build-7" } },
        { trace: 0xa, span: 2, parent: 1, name: "charge", startMs: NOW - 29_990, durationMs: 80, kind: 3, values: { attempt: 2, retry: true, ratio: 0.25 }, resource: { "host.name": "build-7" } },
      ]),
    ),
  });
});

afterAll(() => store.close());

describe("the routes of the Grafana APIs", () => {
  it("matches each route, with the parameter of its path, and no route of the sink", () => {
    expect(grafanaRouteOf("GET", "/loki/api/v1/label/http_route/values")).toEqual({ route: "GET /loki/api/v1/label/{name}/values", param: "http_route" });
    expect(grafanaRouteOf("GET", `/api/v2/traces/${traceId(0xa)}`)).toEqual({ route: "GET /api/v2/traces/{id}", param: traceId(0xa) });
    expect(grafanaRouteOf("POST", "/api/v1/query_range")?.route).toBe("POST /api/v1/query_range");
    expect(grafanaRouteOf("GET", "/api/search/tag/resource.service.name/values")?.param).toBe("resource.service.name");
    // The query routes of the sink stay with the sink: `/api/traces` is its trace search, and `/api/traces/{id}` is Tempo.
    for (const route of QUERY_ROUTES) {
      const [method, path] = route.split(" ") as [string, string];
      expect(grafanaRouteOf(method, path), route).toBeNull();
    }
    expect(grafanaRouteOf("DELETE", "/api/v1/query")).toBeNull();
    expect(new Set(GRAFANA_ROUTES).size).toBe(GRAFANA_ROUTES.length);
  });

  it("reads the times and the durations of each API", () => {
    expect(lokiTimeMs("1766232000", 0)).toBe(1_766_232_000_000);
    expect(lokiTimeMs("1766232000000000000", 0)).toBe(1_766_232_000_000);
    expect(lokiTimeMs("1766232000.5", 0)).toBe(1_766_232_000_500);
    expect(lokiTimeMs("2025-12-20T12:00:00Z", 0)).toBe(Date.UTC(2025, 11, 20, 12));
    expect(lokiTimeMs(null, 7)).toBe(7);
    expect(promTimeMs("1435781430.781", 0)).toBe(1_435_781_430_781);
    expect(promTimeMs("2015-07-01T20:10:51.781Z", 0)).toBe(Date.UTC(2015, 6, 1, 20, 10, 51, 781));
    expect([durationMs("15s"), durationMs("1h30m"), durationMs("100ms"), durationMs("15"), durationMs("0.5")]).toEqual([15_000, 5_400_000, 100, 15_000, 500]);
    expect(() => durationMs("5x")).toThrow(/duration/);
    expect([vectorSum("vector(1)+vector(1)"), vectorSum(" vector(2) "), vectorSum('{service="api"}')]).toEqual([2, 2, null]);
  });
});

describe("the Loki API", () => {
  const range = { start: nanos(NOW - 3_600_000), end: nanos(NOW) };

  it("gives a log query as streams, the newest first, with the labels of each record", () => {
    const body = expectShape(ask("GET /loki/api/v1/query_range", { ...range, query: '{service="api"}', limit: "10" }), "loki-streams") as {
      data: { result: { stream: Record<string, string>; values: [string, string][] }[] };
    };
    expect(body.data.result).toEqual([
      { stream: { http_route: "/pay", service: "api" }, values: [[nanos(NOW - 30_000), "GET /pay 500"]] },
      { stream: { http_route: "/", service: "api" }, values: [[nanos(NOW - 60_000), "GET / 200"]] },
    ]);
    const forward = JSON.parse(String(ask("GET /loki/api/v1/query_range", { ...range, query: '{service="api"}', direction: "forward" }).body)) as typeof body;
    expect(forward.data.result.map((s) => s.stream["http_route"])).toEqual(["/", "/pay"]);
  });

  it("gives a metric query as a matrix on the step", () => {
    const body = expectShape(ask("GET /loki/api/v1/query_range", { ...range, query: 'sum(count_over_time({service="api"}[5m]))', step: "60" }), "loki-matrix") as {
      data: { result: { values: [number, string][] }[] };
    };
    const last = body.data.result[0]!.values.at(-1)!;
    expect(last).toEqual([NOW / 1000, "2"]);
  });

  it("gives a metric query at one time as a vector, and answers the health check of Grafana", () => {
    const body = expectShape(ask("GET /loki/api/v1/query", { query: 'sum(count_over_time({service="api"}[5m]))', time: nanos(NOW) }), "loki-vector") as {
      data: { result: { value: [number, string] }[] };
    };
    expect(body.data.result[0]!.value).toEqual([NOW / 1000, "2"]);
    const health = expectShape(ask("GET /loki/api/v1/query", { query: "vector(1)+vector(1)", time: nanos(NOW) }), "loki-vector") as typeof body;
    expect(health.data.result[0]!.value[1]).toBe("2");
    expect(ask("GET /loki/api/v1/query", { query: '{service="api"}' }).status).toBe(400);
  });

  it("gives the label names and the values of a label", () => {
    expect((expectShape(ask("GET /loki/api/v1/labels", range), "loki-labels") as { data: string[] }).data).toEqual(["http_route", "service"]);
    expect((expectShape(ask("GET /loki/api/v1/label/{name}/values", range, "http_route"), "loki-labels") as { data: string[] }).data).toEqual(["/", "/pay"]);
    expect((expectShape(ask("GET /loki/api/v1/label/{name}/values", range, "service"), "loki-labels") as { data: string[] }).data).toEqual(["api"]);
  });

  it("answers a query out of the subset with 400 and the position", () => {
    const reply = ask("GET /loki/api/v1/query_range", { ...range, query: '{service="api"} | line_format "{{.x}}"' });
    expect(reply.status).toBe(400);
    expect(reply.contentType).toMatch(/^text\/plain/);
    expect(String(reply.body)).toMatch(/position/);
  });
});

describe("the Prometheus API", () => {
  const range = { start: seconds(NOW - 600_000), end: seconds(NOW) };

  it("gives a range query as a matrix, and the histogram series with their names", () => {
    const body = expectShape(ask("POST /api/v1/query_range", { ...range, step: "60s", query: "requests" }), "prometheus-matrix") as {
      data: { result: { metric: Record<string, string>; values: [number, string][] }[] };
    };
    expect(body.data.result).toHaveLength(1);
    expect(body.data.result[0]!.metric).toEqual({ __name__: "requests", route: "/", service: "api" });
    expect(body.data.result[0]!.values.at(-1)).toEqual([NOW / 1000, "7"]);
  });

  it("gives an instant query as a vector, and answers the health check of Grafana", () => {
    const body = expectShape(ask("GET /api/v1/query", { query: "sum(requests)", time: seconds(NOW) }), "prometheus-vector") as {
      data: { result: { value: [number, string] }[] };
    };
    expect(body.data.result[0]!.value).toEqual([NOW / 1000, "7"]);
    const health = expectShape(ask("POST /api/v1/query", { query: "1+1", time: seconds(NOW) }), "prometheus-vector") as typeof body;
    expect(health.data.result[0]!.value[1]).toBe("2");
  });

  it("makes a step larger when it gives too many points, with a warning", () => {
    const body = JSON.parse(String(ask("GET /api/v1/query_range", { start: seconds(NOW - 86_400_000), end: seconds(NOW), step: "1s", query: "requests" }).body)) as {
      status: string;
      warnings: string[];
    };
    expect(body.status).toBe("success");
    expect(body.warnings[0]).toMatch(/step is 87s/);
  });

  it("gives the label names, the values of a label and the series of a selector", () => {
    expect((expectShape(ask("GET /api/v1/labels", range), "prometheus-labels") as { data: string[] }).data).toEqual(["__name__", "le", "route", "service"]);
    const names = (expectShape(ask("GET /api/v1/label/{name}/values", range, "__name__"), "prometheus-labels") as { data: string[] }).data;
    expect(names).toEqual(["duration_bucket", "duration_count", "duration_sum", "requests"]);
    expect((expectShape(ask("GET /api/v1/label/{name}/values", range, "route"), "prometheus-labels") as { data: string[] }).data).toEqual(["/"]);
    expect((expectShape(ask("GET /api/v1/label/{name}/values", range, "le"), "prometheus-labels") as { data: string[] }).data).toEqual(["+Inf", "0.1", "1"]);
    const series = expectShape(ask("GET /api/v1/series", { ...range, "match[]": ["requests"] }), "prometheus-series") as { data: Record<string, string>[] };
    expect(series.data).toEqual([{ __name__: "requests", route: "/", service: "api" }]);
  });

  it("answers a bad query in the error shape of Prometheus", () => {
    const reply = ask("GET /api/v1/query_range", { ...range, step: "60s", query: "topk(1, requests)" });
    expect(reply.status).toBe(400);
    expect(differences(JSON.parse(String(reply.body)), fixture("prometheus-error").body, true)).toEqual([]);
    expect(ask("GET /api/v1/query_range", { ...range, query: "requests" }).status).toBe(400);
  });
});

/** The fields of a protobuf message: the field number and the raw value of each field, in their order */
type Field = readonly [number, bigint | Uint8Array];

/** This function reads the fields of a protobuf message: an independent reader of the wire format, for the test. */
const fieldsOf = (bytes: Uint8Array): Field[] => {
  const out: Field[] = [];
  let at = 0;
  const varint = (): bigint => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = bytes[at++]!;
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
  };
  while (at < bytes.length) {
    const key = Number(varint());
    const wire = key & 7;
    if (wire === 0) out.push([key >> 3, varint()]);
    else if (wire === 1) {
      out.push([key >> 3, new DataView(bytes.buffer, bytes.byteOffset + at, 8).getBigUint64(0, true)]);
      at += 8;
    } else if (wire === 2) {
      const size = Number(varint());
      out.push([key >> 3, bytes.subarray(at, at + size)]);
      at += size;
    } else throw new Error(`wire type ${String(wire)}`);
  }
  return out;
};

const all = (fields: readonly Field[], n: number): Uint8Array[] => fields.filter(([f]) => f === n).map(([, v]) => v as Uint8Array);
const one = (fields: readonly Field[], n: number): bigint | Uint8Array | undefined => fields.find(([f]) => f === n)?.[1];
const str = (value: unknown): string => new TextDecoder().decode(value as Uint8Array);
const hex = (value: unknown): string => Buffer.from(value as Uint8Array).toString("hex");

/** The attributes of a repeated `KeyValue` field, with the field number of the `AnyValue` that holds each value */
const attributesOf = (fields: readonly Field[], n: number): Record<string, [number, unknown]> =>
  Object.fromEntries(
    all(fields, n).map((kv) => {
      const f = fieldsOf(kv);
      const value = fieldsOf(one(f, 2) as Uint8Array)[0]!;
      return [str(one(f, 1)), [value[0], value[0] === 1 ? str(value[1]) : value[1]]];
    }),
  );

describe("the Tempo API", () => {
  const window = { start: seconds(NOW - 3_600_000), end: seconds(NOW) };

  it("answers the echo of the health check", () => {
    expect(ask("GET /api/echo")).toEqual({ status: 200, contentType: "text/plain; charset=utf-8", body: "echo" });
  });

  it("gives a trace as the protobuf of tempopb.Trace, with the exact times, the attributes and the status", () => {
    const reply = ask("GET /api/traces/{id}", {}, traceId(0xa), "application/protobuf");
    expect(reply.contentType).toBe("application/protobuf");
    const batches = all(fieldsOf(reply.body as Uint8Array), 1);
    expect(batches).toHaveLength(1);
    const batch = fieldsOf(batches[0]!);
    expect(attributesOf(fieldsOf(one(batch, 1) as Uint8Array), 1)).toEqual({ "service.name": [1, "api"], "host.name": [1, "build-7"] });
    const spans = all(fieldsOf(all(batch, 2)[0]!), 2).map(fieldsOf);
    expect(spans.map((s) => [hex(one(s, 1)), hex(one(s, 2)), str(one(s, 5))])).toEqual([
      [traceId(0xa), spanId(1), "GET /pay"],
      [traceId(0xa), spanId(2), "charge"],
    ]);
    const [root, charge] = spans as [Field[], Field[]];
    expect(one(root, 4)).toBeUndefined();
    expect(hex(one(charge, 4))).toBe(spanId(1));
    expect(one(charge, 6)).toBe(3n);
    expect(one(charge, 7)).toBe(BigInt(nanos(NOW - 29_990)));
    expect(one(charge, 8)).toBe(BigInt(nanos(NOW - 29_990)) + 80_000_000n);
    expect(attributesOf(charge, 9)).toEqual({ "http.response.status_code": [3, 200n], attempt: [3, 2n], retry: [2, 1n], ratio: [4, 4598175219545276416n] });
    const status = fieldsOf(one(root, 15) as Uint8Array);
    expect([str(one(status, 2)), one(status, 3)]).toEqual(["card declined", 2n]);
    // Grafana reads the status of a span and the scope of a batch as pointers: an unset status and a span with no scope
    // still have an empty message, else the trace view of Grafana stops on a nil pointer.
    expect(one(charge, 15)).toEqual(new Uint8Array());
    expect(one(fieldsOf(all(batch, 2)[0]!), 1)).toEqual(new Uint8Array());
  });

  it("gives a trace of the v2 route as tempopb.TraceByIDResponse, and as OTLP JSON without protobuf", () => {
    const v2 = fieldsOf(ask("GET /api/v2/traces/{id}", {}, traceId(0xa), "application/protobuf").body as Uint8Array);
    expect(all(fieldsOf(one(v2, 1) as Uint8Array), 1)).toHaveLength(1);
    const body = JSON.parse(String(ask("GET /api/v2/traces/{id}", {}, traceId(0xa), "application/json").body)) as {
      trace: { resourceSpans: { scopeSpans: { spans: { spanId: string; startTimeUnixNano: string }[] }[] }[] };
    };
    expect(body.trace.resourceSpans[0]!.scopeSpans[0]!.spans.map((s) => [s.spanId, s.startTimeUnixNano])).toEqual([
      [spanId(1), nanos(NOW - 30_000)],
      [spanId(2), nanos(NOW - 29_990)],
    ]);
    expect(ask("GET /api/traces/{id}", {}, traceId(0xff)).status).toBe(404);
    expect(ask("GET /api/traces/{id}", {}, "nope").status).toBe(400);
  });

  it("gives a TraceQL search in the shape of tempopb.SearchResponse, with no other field", () => {
    const body = expectShape(ask("GET /api/search", { ...window, q: "{ status = error }", limit: "5" }), "tempo-search") as {
      traces: { traceID: string; rootTraceName: string; durationMs: number; spanSet: { matched: number } }[];
    };
    expect(body.traces.map((t) => [t.traceID, t.rootTraceName, t.durationMs, t.spanSet.matched])).toEqual([[traceId(0xa), "GET /pay", 120, 1]]);
    expect(ask("GET /api/search", { ...window, q: "{ .a = }" }).status).toBe(400);
  });

  it("gives the tags and the tag values of both versions", () => {
    const v2 = expectShape(ask("GET /api/v2/search/tags", window), "tempo-tags-v2") as { scopes: { name: string; tags: string[] }[] };
    expect(v2.scopes.slice(0, 2)).toEqual([
      { name: "resource", tags: ["host.name", "service.name"] },
      { name: "span", tags: ["attempt", "http.response.status_code", "ratio", "retry"] },
    ]);
    expect((expectShape(ask("GET /api/search/tags", window), "tempo-tags-v1") as { tagNames: string[] }).tagNames).toContain("service.name");
    const values = expectShape(ask("GET /api/v2/search/tag/{name}/values", window, "resource.service.name"), "tempo-tag-values-v2") as { tagValues: unknown[] };
    expect(values.tagValues).toEqual([{ type: "string", value: "api" }]);
    const attempt = expectShape(ask("GET /api/v2/search/tag/{name}/values", window, ".attempt"), "tempo-tag-values-v2") as { tagValues: unknown[] };
    expect(attempt.tagValues).toEqual([{ type: "int", value: "2" }]);
    expect((expectShape(ask("GET /api/search/tag/{name}/values", window, "name"), "tempo-tag-values-v1") as { tagValues: string[] }).tagValues).toEqual(["GET /pay", "charge"]);
  });
});

describe("the telemetry of a Grafana route", () => {
  it("gives the PromQL query of a route its span under the span of the request", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const otel = startNodeContext({ serviceName: "otel-sink", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
    try {
      otelTrace.getTracer("test").startActiveSpan("request", (span) => {
        try {
          return ask("GET /api/v1/query", { query: "sum(requests)", time: seconds(NOW) });
        } finally {
          span.end();
        }
      });
      const spans = await capture.spans();
      const request = spans.find((span) => span.name === "request");
      const query = spans.find((span) => span.name === "promql points");
      expect(query?.attributes["db.operation.name"]).toBe("promql");
      expect(query?.parentSpanContext?.spanId).toBe(request?.spanContext().spanId);
    } finally {
      await otel.shutdown();
    }
  });
});

describe("the Grafana APIs over HTTP", () => {
  let port = 0;
  let life: Awaited<ReturnType<ReturnType<typeof declare>["run"]>> | undefined;
  const url = (path: string): string => `http://127.0.0.1:${String(port)}${path}`;

  beforeAll(async () => {
    port = await freePort();
    life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => NOW }).run({ process: embeddedProcess() });
    for (const [path, body] of [
      ["/v1/traces", traces([{ trace: 0xb, span: 1, name: "GET /", startMs: NOW - 5000, durationMs: 10 }])],
      ["/v1/metrics", metrics(NOW - 60_000)],
    ] as const) {
      const sent = await fetch(url(path), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(sent.status, path).toBe(200);
    }
  });

  afterAll(async () => {
    await life?.shutdown("the test ended");
  });

  it("reads the parameters of a POST from its form body, as Grafana sends them", async () => {
    const response = await fetch(url("/api/v1/query"), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ query: "sum(requests)", time: seconds(NOW) }).toString(),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ status: "success", data: { resultType: "vector", result: [{ metric: {}, value: [NOW / 1000, "7"] }] } });
  });

  it("gives a trace as protobuf, and keeps the trace search of the sink and its pages at /api/traces", async () => {
    const proto = await fetch(url(`/api/traces/${traceId(0xb)}`), { headers: { accept: "application/protobuf" } });
    expect(proto.status).toBe(200);
    expect(proto.headers.get("content-type")).toBe("application/protobuf");
    const bytes = new Uint8Array(await proto.arrayBuffer());
    expect(all(fieldsOf(bytes), 1)).toHaveLength(1);
    const search = await fetch(url(`/api/traces?since=${String(NOW - 60_000)}`));
    expect(((await search.json()) as { traceId: string }[]).map((t) => t.traceId)).toEqual([traceId(0xb)]);
    // The pages of the trace search stay with the sink: `page` is not a trace id of Tempo.
    const page = await fetch(url(`/api/traces/page?since=${String(NOW - 60_000)}`));
    expect(page.status).toBe(200);
    expect(((await page.json()) as { traces: { traceId: string }[] }).traces.map((t) => t.traceId)).toEqual([traceId(0xb)]);
    const echo = await fetch(url("/api/echo"));
    expect(await echo.text()).toBe("echo");
  });
});
