/**
 * The samples of the Node entries for Weaver. A local collector receives the real OTLP JSON of the exporters of
 * `/node/export`, of `startNodeTelemetry()` of `/node` and of the runtime metrics of `/node/env`. The profiles of
 * `/node/profile` give their resource.
 *
 * The test pins `semconv/samples/otel-ts-node.json`. `UPDATE_SEMCONV_SAMPLES=1` writes the file. The runtime metrics
 * and the resource detectors depend on the machine and on the version of Node.js. Thus each captured metric and
 * resource attribute must be in the file, and the file can have more.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { context, logs, trace } from "@opentelemetry/api";
import { withContext } from "../../src/context.js";
import { reportError } from "../../src/error-record.js";
import { startNodeContext } from "../../src/node-context.js";
import { loggerProviderFromEnv, meterProviderFromEnv, spanProcessorsFromEnv, startRuntimeMetrics } from "../../src/node-env.js";
import { startNodeProfiles } from "../../src/node-profile.js";
import { startNodeTelemetry } from "../../src/node.js";
import type { ProfilesExport } from "../../src/otlp-json.js";
import { tracedFetch } from "../../src/spans.js";
import { weaverSamples, type OtlpExport, type WeaverSample } from "../../src/weaver.js";
import { pinnedSamples, shapesOf, unknownNames } from "../support/semconv.js";

const bodies: OtlpExport[] = [];
let server: Server;

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as OtlpExport);
      response.end("{}");
    });
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("OTEL_EXPORTER_OTLP_PROTOCOL", "http/json");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>((closed) => server.close(() => closed()));
});

/** This function does one of each kind of work of a service: a span, a log record, an error record and a fetch. */
async function work(): Promise<void> {
  await withContext({ "enduser.id": "u", "session.id": "s", "request.id": "r", "record.id": "n", "otel_ts.workspace.id": "w", "client.address": "192.0.2.1" }, async () => {
    await trace.getTracer("app").startActiveSpan("work", async (span) => {
      logs.getLogger("app").emit({ body: "hi" });
      reportError(new Error("boom"));
      // A method that the conventions do not know, and a call that fails: the two extra HTTP names
      await tracedFetch("http://127.0.0.1:9/items", { method: "PURGE" }, { fetch: () => Promise.reject(new TypeError("no network")) }).catch(() => undefined);
      await tracedFetch("http://127.0.0.1:9/items", {}, { fetch: () => Promise.resolve(new Response("ok")) });
      span.end();
    });
  });
}

/** This function holds the event loop for `ms` milliseconds. */
const block = (ms: number): void => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};

/** The samples of `startNodeContext()` with the exporters of `/node/export` and the runtime metrics of `/node/env` */
async function captureContext(): Promise<void> {
  const meterProvider = await meterProviderFromEnv();
  const loggerProvider = await loggerProviderFromEnv();
  const started = startNodeContext({
    serviceName: "api",
    resourceAttributes: { "service.version": "1.0.0" },
    spanProcessors: await spanProcessorsFromEnv(),
    meterProvider: meterProvider!,
    loggerProvider: loggerProvider!,
  });
  const runtime = await startRuntimeMetrics();
  try {
    await work();
    // Time and garbage for the metrics of the event loop and of the collections of the heap
    for (let round = 0; round < 50; round += 1) new Array<number>(100_000).fill(round);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // One real block of the event loop. Without it, only a slow computer records the two metrics of a block.
    block(120);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(context.active()).toBeDefined();
  } finally {
    await started.shutdown();
    runtime?.stop();
  }
}

async function captureTelemetryOfNode(): Promise<void> {
  const started = startNodeTelemetry({ serviceName: "api", stopOnSignals: false });
  try {
    await work();
  } finally {
    await started.shutdown();
  }
}

/** The resource of the profiles of `/node/profile`, as a sample */
async function profileResource(): Promise<WeaverSample> {
  let body: ProfilesExport | undefined;
  const profiles = startNodeProfiles({ serviceName: "api", windowMs: 50, everyMs: 60_000, send: (sent) => Promise.resolve(void (body = sent)) });
  await vi.waitFor(() => expect(body).toBeDefined(), { timeout: 10_000 });
  await profiles?.stop();
  const attributes = body!.resourceProfiles?.[0]?.resource?.attributes ?? [];
  return { resource: { attributes: attributes.map(({ key, value }) => ({ name: key, value: value?.intValue === undefined ? (value?.stringValue ?? "") : Number(value.intValue) })) } };
}

const namesOfResources = (samples: readonly WeaverSample[]): string[] =>
  [...new Set(samples.flatMap((sample) => ("resource" in sample ? sample.resource.attributes.map((attribute) => attribute.name) : [])))].sort();

/** A sample as its text, to find it in a list */
const text = (sample: WeaverSample): string => JSON.stringify(sample);

describe("the samples of the Node entries for Weaver", () => {
  it("have each name in the registry, and are the pinned samples", async () => {
    await captureContext();
    await captureTelemetryOfNode();
    const samples = [...weaverSamples(bodies), await profileResource()];

    expect(unknownNames(samples)).toEqual([]);
    const shapes = shapesOf(samples);
    const file = pinnedSamples("otel-ts-node.json", shapes);
    // The spans and the log records are the same on each machine
    const ofWork = (list: readonly WeaverSample[]): string[] => list.filter((sample) => "span" in sample || "log" in sample).map(text);
    expect(ofWork(shapes)).toEqual(ofWork(file));
    const pinnedMetrics = file.filter((sample) => "metric" in sample).map(text);
    expect(pinnedMetrics).toEqual(expect.arrayContaining(shapes.filter((sample) => "metric" in sample).map(text)));
    expect(namesOfResources(file)).toEqual(expect.arrayContaining(namesOfResources(shapes)));
    // The paths are in the capture, not only allowed by it
    expect(shapes.flatMap((sample) => ("metric" in sample ? sample.metric.name : []))).toEqual(expect.arrayContaining(["lag.event_loop.block.duration", "lag.event_loop.blocks", "nodejs.eventloop.utilization", "v8js.memory.heap.used"]));
    expect(namesOfResources(shapes)).toEqual(expect.arrayContaining(["process.pid", "process.runtime.version", "telemetry.sdk.version"]));
  }, 40_000);
});
