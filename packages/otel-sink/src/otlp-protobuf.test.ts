/**
 * The gate of OTLP protobuf. The bodies come from the real exporters of OpenTelemetry: the protobuf exporters, which
 * are the default of the SDK, and the JSON exporters. The two formats of the same records must give the same rows.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { localDev } from "@mark1russell7/service";
import protobuf from "protobufjs";
import { ROOT_CONTEXT, SpanStatusCode, trace } from "@opentelemetry/api";
import { ExportResultCode, type ExportResult } from "@opentelemetry/core";
import { OTLPLogExporter as JsonLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { OTLPLogExporter as ProtobufLogExporter } from "@opentelemetry/exporter-logs-otlp-proto";
import { OTLPMetricExporter as JsonMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPMetricExporter as ProtobufMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto";
import { OTLPTraceExporter as JsonTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPTraceExporter as ProtobufTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor, type ReadableLogRecord } from "@opentelemetry/sdk-logs";
import { MeterProvider, MetricReader, type ResourceMetrics } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { MAX_BODY_BYTES } from "./index.ts";
import { PROTOBUF_TYPE, protobufBody } from "./otlp-protobuf.ts";
import { logRows, pointRows, spanRows, type LogsExport, type MetricsExport, type TracesExport } from "./otlp.ts";
import { startSink } from "../test/sink.test-util.ts";

const resource = resourceFromAttributes({ "service.name": "api", "process.pid": 4242, "host.tags": ["a", "b"] });

/** A value of each type of an attribute, with the values that protobuf can leave out: false, 0 and the empty string */
const EVERY_TYPE = {
  text: "é ✓",
  empty: "",
  yes: true,
  no: false,
  zero: 0,
  negative: -7,
  big: 2 ** 52,
  ratio: -0.25,
  none: Number.NaN,
  list: [1, 2, 3],
  words: ["x", ""],
};

const sdkSpans = (): ReadableSpan[] => {
  const memory = new InMemorySpanExporter();
  const provider = new TracerProvider({ resource, spanProcessors: [new SimpleSpanProcessor({ exporter: memory })] });
  const tracer = provider.getTracer("scope-a", "1.2.3");
  const parent = tracer.startSpan("GET /users", { kind: 1, attributes: EVERY_TYPE });
  const inside = trace.setSpan(ROOT_CONTEXT, parent);
  const child = tracer.startSpan("SELECT", { links: [{ context: parent.spanContext(), attributes: { why: "retry" } }] }, inside);
  child.addEvent("exception", { "exception.message": "no rows" });
  child.setStatus({ code: SpanStatusCode.ERROR, message: "failed" });
  child.end();
  parent.end();
  return memory.getFinishedSpans();
};

const sdkLogs = (): ReadableLogRecord[] => {
  const memory = new InMemoryLogRecordExporter();
  const provider = new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter: memory })] });
  const logger = provider.getLogger("scope-l", "0.1.0");
  const context = trace.setSpanContext(ROOT_CONTEXT, { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331", traceFlags: 1 });
  logger.emit({ severityNumber: 17, severityText: "ERROR", body: "the query failed", attributes: EVERY_TYPE, context });
  logger.emit({ eventName: "deploy.done", body: { nested: { count: 0, list: [true, "two"] } }, attributes: { raw: new Uint8Array([0, 255, 16]) } });
  return memory.getFinishedLogRecords();
};

class PullReader extends MetricReader {
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

const sdkMetrics = async (): Promise<ResourceMetrics> => {
  const reader = new PullReader();
  const meter = new MeterProvider({ resource, readers: [reader] }).getMeter("scope-m");
  meter.createCounter("requests").add(7, { route: "/" });
  meter.createUpDownCounter("queue").add(-3);
  meter.createGauge("temperature").record(0);
  meter.createGauge("load").record(1.5);
  meter.createGauge("no value").record(Number.NaN);
  meter.createGauge("no limit").record(Number.NEGATIVE_INFINITY);
  const duration = meter.createHistogram("duration", { advice: { explicitBucketBoundaries: [0.1, 1] } });
  for (const value of [0, 0.5, 2]) duration.record(value);
  // The start of a counter is its first record in whole milliseconds, and it must be before the time of the point.
  await delay(5);
  const { resourceMetrics, errors } = await reader.collect();
  expect(errors).toEqual([]);
  return resourceMetrics;
};

interface Exporter<T> {
  export(items: T, done: (result: ExportResult) => void): void;
  shutdown(): Promise<void>;
}

const send = async <T>(exporter: Exporter<T>, items: T): Promise<ExportResult> => {
  const result = await new Promise<ExportResult>((resolve) => exporter.export(items, resolve));
  await exporter.shutdown();
  return result;
};

/** The content type and the body that an exporter sends, from a server that keeps them */
const bodyOf = async <T>(make: (url: string) => Exporter<T>, items: T): Promise<{ type: string; body: Buffer }> => {
  const seen: { type: string; body: Buffer }[] = [];
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part));
    req.on("end", () => {
      seen.push({ type: String(req.headers["content-type"]), body: Buffer.concat(parts) });
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const result = await send(make(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`), items);
    expect(result.code).toBe(ExportResultCode.SUCCESS);
  } finally {
    server.closeAllConnections();
    server.close();
  }
  expect(seen).toHaveLength(1);
  return seen[0]!;
};

/** The rows of the same records from the protobuf exporter and from the JSON exporter */
const bothRows = async <T, B, R>(
  path: string,
  rows: (body: B) => R[],
  items: T,
  protobuf: (url: string) => Exporter<T>,
  json: (url: string) => Exporter<T>,
): Promise<{ fromProtobuf: R[]; fromJson: R[] }> => {
  const binary = await bodyOf(protobuf, items);
  const text = await bodyOf(json, items);
  expect([binary.type, text.type]).toEqual([PROTOBUF_TYPE, "application/json"]);
  return { fromProtobuf: rows(protobufBody(path, binary.body) as B), fromJson: rows(JSON.parse(text.body.toString("utf8")) as B) };
};

describe("the bodies of the real exporters", () => {
  it("gives the same span rows from protobuf as from JSON", async () => {
    const spans = sdkSpans();
    const { fromProtobuf, fromJson } = await bothRows(
      "/v1/traces",
      (body: TracesExport) => spanRows(body),
      spans,
      (url) => new ProtobufTraceExporter({ url }),
      (url) => new JsonTraceExporter({ url }),
    );
    expect(fromProtobuf).toEqual(fromJson);
    const [child, parent] = fromProtobuf;
    expect([child?.name, parent?.name, child?.status, child?.statusMessage]).toEqual(["SELECT", "GET /users", 2, "failed"]);
    // The ids are hex, and each time is exact in nanoseconds.
    expect([child?.traceId, child?.spanId, child?.parentId]).toEqual([spans[0]!.spanContext().traceId, spans[0]!.spanContext().spanId, parent?.spanId]);
    const [seconds, nanos] = spans[0]!.startTime;
    expect(child?.startNs).toBe(BigInt(seconds) * 1_000_000_000n + BigInt(nanos));
    expect(child?.links).toEqual([{ traceId: parent?.traceId, spanId: parent?.spanId, attributes: '{"why":"retry"}' }]);
    expect(JSON.parse(parent!.attributes)).toEqual({ ...EVERY_TYPE, none: null });
  });

  it("gives the same log rows from protobuf as from JSON", async () => {
    const { fromProtobuf, fromJson } = await bothRows(
      "/v1/logs",
      (body: LogsExport) => logRows(body),
      sdkLogs(),
      (url) => new ProtobufLogExporter({ url }),
      (url) => new JsonLogExporter({ url }),
    );
    expect(fromProtobuf).toEqual(fromJson);
    expect(fromProtobuf.map((row) => [row.body, row.severity, row.eventName, row.traceId])).toEqual([
      ["the query failed", 17, null, "0af7651916cd43dd8448eb211c80319c"],
      ['{"nested":{"count":0,"list":[true,"two"]}}', null, "deploy.done", null],
    ]);
    expect(fromProtobuf[1]?.attributes).toBe('{"raw":"AP8Q"}');
  });

  it("gives the same metric points from protobuf as from JSON", async () => {
    const { fromProtobuf, fromJson } = await bothRows(
      "/v1/metrics",
      (body: MetricsExport) => pointRows(body),
      await sdkMetrics(),
      (url) => new ProtobufMetricExporter({ url }),
      (url) => new JsonMetricExporter({ url }),
    );
    expect(fromProtobuf).toEqual(fromJson);
    expect(fromProtobuf.map((row) => [row.metric, row.value, row.histogram])).toEqual([
      ["requests", 7, null],
      ["queue", -3, null],
      ["temperature", 0, null],
      ["load", 1.5, null],
      ["no value", null, null],
      ["no limit", null, null],
      ["duration", 2.5, '{"count":3,"explicitBounds":[0.1,1],"bucketCounts":[1,1,1]}'],
    ]);
    // The SDK gives the time of the first record of a counter and of a histogram. The other metrics can go down.
    const started = fromProtobuf.filter((row) => row.startNs !== undefined);
    expect(started.map((row) => row.metric)).toEqual(expect.arrayContaining(["requests", "duration"]));
    expect(started.map((row) => row.metric)).not.toEqual(expect.arrayContaining(["queue"]));
    for (const row of started) expect(row.startNs).toBeLessThan(row.timeNs);
  });
});

/** The wire types of protobuf: 64 bits and a length */
const BITS64 = 1;
const LENGTH = 2;

/**
 * This function writes a metrics export of one gauge point with a unit and one exemplar, field by field, with the field
 * numbers of opentelemetry-proto 1.x. The SDK of JavaScript records no exemplars, so no exporter can make this body.
 */
const exemplarProtobuf = (): Uint8Array => {
  const w = protobuf.Writer.create();
  const tag = (field: number, wire: number): protobuf.Writer => w.uint32((field << 3) | wire);
  tag(1, LENGTH).fork(); // ExportMetricsServiceRequest.resource_metrics
  tag(1, LENGTH).fork(); // ResourceMetrics.resource
  tag(1, LENGTH).fork(); // Resource.attributes
  tag(1, LENGTH).string("service.name");
  tag(2, LENGTH).fork(); // KeyValue.value
  tag(1, LENGTH).string("api");
  w.ldelim().ldelim().ldelim();
  tag(2, LENGTH).fork(); // ResourceMetrics.scope_metrics
  tag(2, LENGTH).fork(); // ScopeMetrics.metrics
  tag(1, LENGTH).string("latency");
  tag(3, LENGTH).string("s"); // Metric.unit
  tag(5, LENGTH).fork(); // Metric.gauge
  tag(1, LENGTH).fork(); // Gauge.data_points
  tag(3, BITS64).fixed64("1700000000000000000");
  tag(4, BITS64).double(0.25);
  tag(5, LENGTH).fork(); // NumberDataPoint.exemplars
  tag(2, BITS64).fixed64("1700000000000000001");
  tag(3, BITS64).double(0.3);
  tag(4, LENGTH).bytes(Buffer.from("00f067aa0ba902b7", "hex"));
  tag(5, LENGTH).bytes(Buffer.from("4bf92f3577b34da6a3ce929d0e0e4736", "hex"));
  tag(7, LENGTH).fork(); // Exemplar.filtered_attributes
  tag(1, LENGTH).string("user");
  tag(2, LENGTH).fork();
  tag(1, LENGTH).string("u-1");
  w.ldelim().ldelim();
  w.ldelim().ldelim().ldelim().ldelim().ldelim().ldelim();
  return w.finish();
};

/** The same export as `exemplarProtobuf`, in OTLP JSON */
const EXEMPLAR_JSON: MetricsExport = {
  resourceMetrics: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
      scopeMetrics: [
        {
          metrics: [
            {
              name: "latency",
              unit: "s",
              gauge: {
                dataPoints: [
                  {
                    timeUnixNano: "1700000000000000000",
                    asDouble: 0.25,
                    exemplars: [
                      {
                        timeUnixNano: "1700000000000000001",
                        asDouble: 0.3,
                        spanId: "00f067aa0ba902b7",
                        traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
                        filteredAttributes: [{ key: "user", value: { stringValue: "u-1" } }],
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    },
  ],
};

describe("the metric fields of OTLP protobuf", () => {
  it("keeps the unit and the exemplars of a point, as from JSON", () => {
    const fromProtobuf = pointRows(protobufBody("/v1/metrics", exemplarProtobuf()) as MetricsExport);
    const fromJson = pointRows(EXEMPLAR_JSON);
    expect(fromProtobuf).toEqual(fromJson);
    expect(fromProtobuf[0]?.unit).toBe("s");
    expect(fromProtobuf[0]?.exemplars).toContain("4bf92f3577b34da6a3ce929d0e0e4736");
  });
});

describe("the receiver of OTLP protobuf", () => {
  it("takes the exports of the protobuf exporters, with gzip and without it, and refuses a bad body", async () => {
    const { life, port } = await startSink({ profile: localDev, path: ":memory:" });
    const url = (path: string) => `http://127.0.0.1:${port}${path}`;
    const post = (path: string, body: Uint8Array, headers: Record<string, string> = {}) =>
      fetch(url(path), { method: "POST", headers: { "content-type": PROTOBUF_TYPE, ...headers }, body });
    const gzip = "gzip" as NonNullable<NonNullable<ConstructorParameters<typeof ProtobufTraceExporter>[0]>["compression"]>;
    try {
      const results = [
        await send(new ProtobufTraceExporter({ url: url("/v1/traces") }), sdkSpans()),
        await send(new ProtobufTraceExporter({ url: url("/v1/traces"), compression: gzip }), sdkSpans()),
        await send(new ProtobufLogExporter({ url: url("/v1/logs") }), sdkLogs()),
        await send(new ProtobufMetricExporter({ url: url("/v1/metrics") }), await sdkMetrics()),
      ];
      expect(results.map((result) => result.code)).toEqual(results.map(() => ExportResultCode.SUCCESS));
      const stats = (await (await fetch(url("/api/stats"))).json()) as { sizes: Record<string, { rows: number }> };
      expect([stats.sizes["spans"]?.rows, stats.sizes["logs"]?.rows, stats.sizes["points"]?.rows]).toEqual([4, 2, 7]);

      // The success is the empty response message, in protobuf.
      const empty = await post("/v1/traces", new Uint8Array());
      expect([empty.status, empty.headers.get("content-type"), (await empty.arrayBuffer()).byteLength]).toEqual([200, PROTOBUF_TYPE, 0]);
      // A field 1 that says 100 bytes and has 1
      const cut = await post("/v1/traces", new Uint8Array([0x0a, 100, 0]));
      expect([cut.status, ((await cut.json()) as { error: string }).error]).toEqual([400, expect.stringContaining("not OTLP protobuf")]);
      // A span with no ids has the same refusal as in JSON: field 1 (ResourceSpans), field 2 (ScopeSpans), field 2 (Span)
      const noIds = await post("/v1/traces", new Uint8Array([0x0a, 4, 0x12, 2, 0x12, 0]));
      expect([noIds.status, await noIds.json()]).toEqual([400, { error: "a span has no traceId or no spanId" }]);
      const large = await post("/v1/traces", gzipSync(new Uint8Array(MAX_BODY_BYTES + 1)), { "content-encoding": "gzip" });
      expect(large.status).toBe(413);
      // The profiles path has no protobuf.
      expect((await post("/v1development/profiles", new Uint8Array())).status).toBe(415);
    } finally {
      await life.shutdown();
    }
  });

  it("refuses a value that nests too deep", () => {
    // Each level is a field of length-delimited bytes: AnyValue.array_value (5) and ArrayValue.values (1).
    const field = (number: number, inside: Buffer): Buffer => {
      const length: number[] = [];
      for (let left = inside.length; ; left >>>= 7) {
        length.push(left > 127 ? (left & 127) | 128 : left);
        if (left <= 127) break;
      }
      return Buffer.concat([Buffer.from([(number << 3) | 2, ...length]), inside]);
    };
    let value: Buffer = Buffer.alloc(0);
    for (let level = 0; level < 1000; level++) value = field(5, field(1, value));
    // LogRecord.body (5) in ScopeLogs.log_records (2) in ResourceLogs.scope_logs (2) in the request (1)
    const body = field(1, field(2, field(2, field(5, value))));
    expect(() => protobufBody("/v1/logs", body)).toThrow(/not OTLP protobuf: maximum nesting depth/);
  });
});
