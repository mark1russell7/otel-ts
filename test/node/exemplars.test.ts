/**
 * The exemplars of the metric points (docs/CONTEXT-DESIGN.md, "Where an id goes"). The SDK for JavaScript records none
 * today, so this file is a tripwire. The test with `it.fails` goes red with the first release of the SDK that records
 * them. Then take `.fails` off, and correct the texts that say that the SDK records none (the README, the design and the
 * roadmap). The sink already keeps the exemplars, and its link from a metric point to a trace follows them.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { metrics, trace } from "@opentelemetry/api";
import type { MetricsExport, OtlpExemplar } from "../../src/otlp-json.js";
import { startNodeContext } from "../../src/node-context.js";
import { exportMeterProvider } from "../../src/node-export.js";

afterEach(() => void vi.unstubAllEnvs());

/** One exported histogram point: its count, and its exemplars */
interface Point {
  readonly count: number;
  readonly exemplars: readonly OtlpExemplar[];
}

/** This function gives the histogram points of the bodies of `/v1/metrics` with the name `name`. */
const pointsOf = (bodies: readonly string[], name: string): Point[] =>
  bodies
    .flatMap((body) => (JSON.parse(body) as MetricsExport).resourceMetrics ?? [])
    .flatMap((resource) => resource.scopeMetrics ?? [])
    .flatMap((scope) => scope.metrics ?? [])
    .filter((metric) => metric.name === name)
    .flatMap((metric) => metric.histogram?.dataPoints ?? [])
    .map((point) => ({ count: Number(point.count), exemplars: point.exemplars ?? [] }));

/** This function records one histogram value in a sampled span. It gives the ids of the span and the bodies that a real receiver got. */
const recordInSpan = async (): Promise<{ readonly traceId: string; readonly spanId: string; readonly bodies: string[] }> => {
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.url === "/v1/metrics") bodies.push(body);
      res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // The OTLP exporter reads its endpoint from process.env.
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", endpoint);
    const meterProvider = exportMeterProvider({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: endpoint, OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" } });
    const started = startNodeContext({ serviceName: "otel-ts-exemplars", env: {}, ...(meterProvider ? { meterProvider } : {}) });
    const ids = trace.getTracer("exemplars").startActiveSpan("work", (span) => {
      metrics.getMeter("exemplars").createHistogram("work.duration", { unit: "s" }).record(0.25);
      span.end();
      return span.spanContext();
    });
    await started.shutdown();
    return { traceId: ids.traceId, spanId: ids.spanId, bodies };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

describe("the exemplars of a histogram point", () => {
  it("has the point of a value that a sampled span recorded", async () => {
    const { bodies, traceId } = await recordInSpan();
    expect(traceId).toMatch(/^(?!0{32})[0-9a-f]{32}$/);
    expect(pointsOf(bodies, "work.duration").at(-1)?.count).toBe(1);
  });

  // The upstream change is https://github.com/open-telemetry/opentelemetry-js/pull/6830. When this test goes red, read the head of this file.
  it.fails("has the trace id and the span id of that span", async () => {
    const { bodies, traceId, spanId } = await recordInSpan();
    expect(pointsOf(bodies, "work.duration").at(-1)?.exemplars).toMatchObject([{ traceId, spanId }]);
  });

  it("is found in a body that has one, so the tripwire sees the first SDK that records them", () => {
    const exemplar = { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331", asDouble: 0.25 };
    const body: MetricsExport = { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "work.duration", histogram: { dataPoints: [{ count: 1, exemplars: [exemplar] }] } }] }] }] };
    expect(pointsOf([JSON.stringify(body)], "work.duration")).toEqual([{ count: 1, exemplars: [exemplar] }]);
  });
});
