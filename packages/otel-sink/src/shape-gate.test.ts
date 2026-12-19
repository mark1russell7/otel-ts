/**
 * The gate on the shape of real traces. Two services run in their own processes with `startNodeTelemetry` and export
 * over OTLP/HTTP to a sink in this process. `front` takes each request in a SERVER span (`runInIncomingSpan`), does
 * its own work in an INTERNAL span, and calls `back` with `tracedFetch`. `back` continues the trace of the
 * `traceparent` header in its SERVER span, and reads SQLite through the trace of `@mark1russell7/sqlite`. The sink
 * then gives the shape of its store (`GET /api/trace-shape`), and the floors of `FLOORS` must hold.
 *
 * Thus the gate fails when a part of the chain makes each trace one span, or drops the trace between two processes:
 * the context manager of the SDK, the CLIENT span and the `traceparent` header of `tracedFetch`, the remote parent of
 * the SERVER span, the parent of a SQLite statement, the OTLP exporter, the receiver of the sink or the query of the
 * shape. Two controls show that the floors can fail: a `front` that calls with no `traceparent`, and a `front` that
 * names a parent span that it does not export (the fault of a caller that does not export its spans).
 *
 * The sink in this process registers no SDK, so it adds no span of its own to the store.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { afterEach, describe, expect, it } from "vitest";
import { freePort } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import type { TraceShape } from "./shape.ts";
import { traceShapeBreaks, type TraceShapeFloors } from "./shape-floor.ts";

/** The count of the requests to `front` in each case */
const REQUESTS = 4;

/**
 * The floors of the fixture. Each trace has 5 spans: the SERVER, INTERNAL and CLIENT spans of `front`, and the SERVER
 * span and the SQLite span of `back`. So each trace is deep and crosses two services, and no span names a parent that
 * is not in the store.
 */
const FLOORS: TraceShapeFloors = {
  crossService: REQUESTS,
  services: (["front", "back"] as const).flatMap((service) => [
    { service, measure: "deep.share", limit: 1 },
    { service, measure: "spans_per_trace.p50", limit: 5 },
    { service, measure: "cross_service.count", limit: REQUESTS },
    { service, measure: "orphans.count", limit: 0 },
  ]),
};

/** How `front` calls `back`: with `tracedFetch`, with a bare fetch, or with a `traceparent` of a span that it does not export */
type CallMode = "traced" | "bare" | "orphan";

/**
 * The program of one service. It reads its settings from the environment: `SERVICE` (the service name), `PORT`,
 * `DOWNSTREAM` (the URL of `back`, only for `front`) and `MODE`. The test process gives the OTLP endpoint and the
 * JSON protocol of the sink. At SIGTERM the service closes its server, flushes its spans and exits.
 */
const SERVICE_PROGRAM = `
import { createServer } from "node:http";
import { trace } from "@opentelemetry/api";
import { startNodeTelemetry } from "@mark1russell7/otel-ts/node";
import { runInIncomingSpan } from "@mark1russell7/otel-ts/incoming-span";
import { tracedFetch } from "@mark1russell7/otel-ts/spans";
import { openDatabase } from "@mark1russell7/sqlite";
import { sqliteTrace } from "@mark1russell7/sqlite/otel";

const { SERVICE, PORT, DOWNSTREAM, MODE } = process.env;
const telemetry = startNodeTelemetry({ serviceName: SERVICE, stopOnSignals: false });
const tracer = trace.getTracer("shape-gate");
// The SDK is registered before the open, so each statement gets its span
const db = openDatabase(":memory:", { trace: sqliteTrace({ namespace: "stock" }) });
db.exec("CREATE TABLE stock (sku TEXT PRIMARY KEY, count INTEGER NOT NULL)");
db.prepare("INSERT INTO stock (sku, count) VALUES (?, ?)").run("a", 3);
const read = db.prepare("SELECT count FROM stock WHERE sku = ?");

async function callBack() {
  const price = tracer.startActiveSpan("price", (span) => { span.end(); return 12; });
  if (MODE === "traced") return [price, await (await tracedFetch(DOWNSTREAM)).text()];
  const headers = {};
  if (MODE === "orphan") {
    // The trace of this request, with a parent span that no exporter sends
    headers.traceparent = "00-" + trace.getActiveSpan().spanContext().traceId + "-" + "ab".repeat(8) + "-01";
  }
  return [price, await (await fetch(DOWNSTREAM, { headers })).text()];
}

const server = createServer((req, res) => {
  const attributes = { "http.request.method": req.method, "url.path": req.url };
  runInIncomingSpan("GET " + req.url, req.headers, async () => {
    const body = DOWNSTREAM ? JSON.stringify(await callBack()) : String(read.get("a").count);
    res.end(body);
  }, { tracer, attributes }).catch((error) => { res.statusCode = 500; res.end(String(error)); });
});
server.listen(Number(PORT), "127.0.0.1", () => process.stdout.write("ready\\n"));
process.on("SIGTERM", () => {
  server.close();
  telemetry.shutdown().then(() => process.exit(0), () => process.exit(1));
});
`;

/** The folder of the package: the program resolves its imports from the dependencies of the package */
const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));

interface Service {
  readonly url: string;
  readonly child: ChildProcess;
}

const children: ChildProcess[] = [];
const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  for (const stop of stops.splice(0).reverse()) await stop();
});

/** This function starts one service in its own process, and gives its URL when it listens. */
async function startService(service: string, endpoint: string, env: Record<string, string> = {}): Promise<Service> {
  const port = await freePort();
  const child = spawn(process.execPath, ["--input-type=module", "-e", SERVICE_PROGRAM], {
    cwd: PACKAGE_DIR,
    env: {
      ...process.env,
      SERVICE: service,
      PORT: String(port),
      OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_LOGS_EXPORTER: "none",
      OTEL_METRICS_EXPORTER: "none",
      OTEL_TRACES_SAMPLER: "always_on",
      NODE_NO_WARNINGS: "1",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let errors = "";
  child.stderr?.on("data", (chunk: Buffer) => (errors += chunk.toString()));
  const exit = once(child, "exit").then(() => {
    throw new Error(`The service ${service} stopped before it listened: ${errors}`);
  });
  await Promise.race([once(child.stdout as NodeJS.ReadableStream, "data"), exit]);
  exit.catch(() => undefined);
  return { url: `http://127.0.0.1:${port}`, child };
}

/** This function stops a service with SIGTERM: the service flushes its spans to the sink before it exits. */
async function stopService(service: Service): Promise<void> {
  const exit = once(service.child, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
  service.child.kill("SIGTERM");
  const [code] = await exit;
  expect(code).toBe(0);
}

/**
 * This function starts a sink and the two services, sends `REQUESTS` requests to `front` with no trace header, stops
 * the services, and gives the shape of the store of the sink.
 */
async function shapeOf(mode: CallMode): Promise<TraceShape> {
  const port = await freePort();
  const life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:" }).run({ process: embeddedProcess() });
  stops.push(async () => {
    await life.shutdown("the test ended");
  });
  const sink = `http://127.0.0.1:${port}`;
  const back = await startService("back", sink);
  const front = await startService("front", sink, { DOWNSTREAM: `${back.url}/stock`, MODE: mode });
  for (let i = 0; i < REQUESTS; i += 1) {
    const response = await fetch(`${front.url}/checkout`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([12, "3"]);
  }
  await stopService(front);
  await stopService(back);
  const response = await fetch(`${sink}/api/trace-shape?since=0`);
  expect(response.status).toBe(200);
  return (await response.json()) as TraceShape;
}

describe("the shape of real traces across two processes", () => {
  it("holds each floor: deep traces, traces across the services and no missing parent", async () => {
    const shape = await shapeOf("traced");
    expect(traceShapeBreaks(shape, FLOORS)).toEqual([]);
    expect(shape.traces).toBe(REQUESTS);
  }, 60_000);

  it("breaks the floors of the traces across services when the caller sends no traceparent", async () => {
    const shape = await shapeOf("bare");
    const broken = traceShapeBreaks(shape, FLOORS).map((entry) => `${entry.service ?? "all"} ${entry.measure}`);
    // Each request is two traces: front with 2 spans (no CLIENT span), back with 2 spans
    expect(shape.traces).toBe(2 * REQUESTS);
    expect(broken).toEqual(["all cross_service.traces", "front spans_per_trace.p50", "front cross_service.count", "back spans_per_trace.p50", "back cross_service.count"]);
  }, 60_000);

  it("breaks the floor of the orphans when the caller names a parent span that it does not export", async () => {
    const shape = await shapeOf("orphan");
    const broken = traceShapeBreaks(shape, FLOORS).map((entry) => `${entry.service ?? "all"} ${entry.measure}`);
    // front has no CLIENT span here, so each trace has 4 spans
    expect(broken).toEqual(["front spans_per_trace.p50", "back spans_per_trace.p50", "back orphans.count"]);
  }, 60_000);
});
