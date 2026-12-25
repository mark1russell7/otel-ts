/**
 * The gate on the shape of real traces. Two services run in their own processes with `startNodeTelemetry` and export
 * over OTLP/HTTP to a sink in this process. `front` takes each request in a SERVER span (`runInIncomingSpan`), does
 * its own work in an INTERNAL span, and calls `back` with `tracedFetch`. Then it queues a job with `captureLink`, and
 * does the job after the reply in a CONSUMER span of a new trace with a link to the request (`runInLinkedSpan`). The
 * job calls `back` too. `back` continues the trace of the `traceparent` header in its SERVER span, and reads SQLite
 * through the trace of `@mark1russell7/sqlite`. The INTERNAL span of `front` fails, and `failSpan` gives it its `error.type`. The sink then gives the shape of its store (`GET /api/trace-shape`).
 * No value can be worse than its floor in `FLOORS`, and no value can be better: a gain fails until `FLOORS` gets it.
 *
 * Thus the gate fails when a part of the chain makes each trace one span, drops the trace between two processes, or
 * drops the link of a job: the context manager of the SDK, the CLIENT span and the `traceparent` header of
 * `tracedFetch`, the remote parent of the SERVER span, the parent of a SQLite statement, the link of
 * `runInLinkedSpan`, the OTLP exporter, the receiver of the sink, its table of links or the query of the shape. Five
 * controls show that the floors can fail: a `front` that calls with no `traceparent`, a `front` that names a parent
 * span that it does not export (the fault of a caller that does not export its spans), a job with no link, a job
 * with a link to a span that no exporter sends, and a failed span with no `error.type`.
 *
 * The sink in this process registers no SDK, so it adds no span of its own to the store.
 */
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { ChildServerError, childServerGroup } from "@mark1russell7/rigor-testkit/child";
import { localDev } from "@mark1russell7/service";
import { afterEach, describe, expect, it } from "vitest";
import type { TraceShape } from "./shape.ts";
import { traceShapeBreaks, traceShapeGains, type TraceShapeFloors } from "./shape-floor.ts";
import { startSink } from "../test/sink.test-util.ts";

/** The count of the requests to `front` in each case */
const REQUESTS = 4;

/**
 * The floors of the fixture. Each request makes two traces of 5 spans each. The trace of the request has the SERVER,
 * INTERNAL and CLIENT spans of `front`, and the SERVER span and the SQLite span of `back`. The trace of its job has the
 * CONSUMER, INTERNAL and CLIENT spans of `front`, and the same two spans of `back`. So each trace is deep and crosses
 * two services, no span names a parent that is not in the store, and each job links to a span in the store.
 *
 * Raise a floor when a change makes a gain: the test gives each value that is better than its floor.
 */
const FLOORS: TraceShapeFloors = {
  crossService: 2 * REQUESTS,
  services: [
    ...(["front", "back"] as const).flatMap((service) => [
      { service, measure: "deep.share", limit: 1 },
      { service, measure: "spans_per_trace.p50", limit: 5 },
      { service, measure: "cross_service.count", limit: 2 * REQUESTS },
      { service, measure: "orphans.count", limit: 0 },
    ]),
    { service: "front", measure: "linked.count", limit: REQUESTS },
    { service: "front", measure: "dangling_links.count", limit: 0 },
    { service: "front", measure: "untyped_errors.count", limit: 0 },
  ],
};

/**
 * How `front` works: `traced` calls `back` with `tracedFetch` and links each job to its request. `bare` calls with a
 * fetch with no `traceparent`. `orphan` calls with a `traceparent` of a span that it does not export. `unlinked` does
 * each job with no link. `dangling` links each job to a span that it does not export. `untyped` sets the status of its
 * failed span with no `error.type`.
 */
type CallMode = "traced" | "bare" | "orphan" | "unlinked" | "dangling" | "untyped";

/**
 * The program of one service. It reads its settings from the environment: `SERVICE` (the service name), `PORT`,
 * `DOWNSTREAM` (the URL of `back`, only for `front`) and `MODE`. The test process gives the OTLP endpoint and the
 * JSON protocol of the sink. At SIGTERM the service closes its server, flushes its spans and exits.
 */
const SERVICE_PROGRAM = `
import { createServer } from "node:http";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { failSpan, withErrorKind } from "@mark1russell7/otel-ts/error-kind";
import { startNodeTelemetry } from "@mark1russell7/otel-ts/node";
import { runInIncomingSpan } from "@mark1russell7/otel-ts/incoming-span";
import { captureLink, runInLinkedSpan, tracedFetch } from "@mark1russell7/otel-ts/spans";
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
  const price = tracer.startActiveSpan("price", (span) => {
    // The new price is not there, so the old price is the answer. The span of this work failed.
    if (MODE === "untyped") span.setStatus({ code: SpanStatusCode.ERROR, message: "no new price" });
    else failSpan(span, withErrorKind(new Error("no new price"), "not-found"));
    span.end();
    return 12;
  });
  if (MODE !== "bare" && MODE !== "orphan") return [price, await (await tracedFetch(DOWNSTREAM)).text()];
  const headers = {};
  if (MODE === "orphan") {
    // The trace of this request, with a parent span that no exporter sends
    headers.traceparent = "00-" + trace.getActiveSpan().spanContext().traceId + "-" + "ab".repeat(8) + "-01";
  }
  return [price, await (await fetch(DOWNSTREAM, { headers })).text()];
}

// The jobs that run after their reply. SIGTERM waits for them before the flush.
const jobs = new Set();
const jobAttributes = { "messaging.system": "shape-gate", "messaging.operation.type": "process" };

/** The cause of a job: the active request, no cause, or a span that no exporter sends */
function causeOf() {
  if (MODE === "unlinked") return undefined;
  if (MODE === "dangling") return "00-" + trace.getActiveSpan().spanContext().traceId + "-" + "cd".repeat(8) + "-01";
  return captureLink();
}

function queue(cause) {
  const job = new Promise((resolve) => setImmediate(resolve)).then(() =>
    runInLinkedSpan("process checkout", [cause], callBack, { tracer, kind: SpanKind.CONSUMER, attributes: jobAttributes }),
  );
  jobs.add(job);
  job.then(() => jobs.delete(job), (error) => { process.stderr.write(String(error)); process.exitCode = 1; });
}

const server = createServer((req, res) => {
  const attributes = { "http.request.method": req.method, "url.path": req.url };
  runInIncomingSpan("GET " + req.url, req.headers, async () => {
    if (!DOWNSTREAM) return res.end(String(read.get("a").count));
    const body = JSON.stringify(await callBack());
    queue(causeOf());
    res.end(body);
  }, { tracer, attributes }).catch((error) => { res.statusCode = 500; res.end(String(error)); });
});
server.listen(Number(PORT), "127.0.0.1", () => process.stdout.write(server.address().port + "\\n"));
process.on("SIGTERM", () => {
  server.close();
  Promise.allSettled([...jobs])
    .then(() => telemetry.shutdown())
    .then(() => process.exit(process.exitCode ?? 0), () => process.exit(1));
});
`;

/** The folder of the package: the program resolves its imports from the dependencies of the package */
const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));

interface Service {
  readonly url: string;
  readonly child: ChildProcess;
}

const services = childServerGroup();
const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  await services.stopAll();
  for (const stop of stops.splice(0).reverse()) await stop();
});

/** This function starts one service in its own process, and gives its URL when it listens. */
async function startService(service: string, endpoint: string, env: Record<string, string> = {}): Promise<Service> {
  const server = await services.start({
    command: process.execPath,
    args: ["--input-type=module", "-e", SERVICE_PROGRAM],
    cwd: PACKAGE_DIR,
    env: {
      ...process.env,
      SERVICE: service,
      PORT: "0",
      OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_LOGS_EXPORTER: "none",
      OTEL_METRICS_EXPORTER: "none",
      OTEL_TRACES_SAMPLER: "always_on",
      NODE_NO_WARNINGS: "1",
      ...env,
    },
    timeoutMs: 30_000,
  }).catch((error: unknown) => {
    const output = error instanceof ChildServerError ? error.output : "";
    throw new Error(`The service ${service} did not listen: ${output}`, { cause: error });
  });
  return { url: `http://127.0.0.1:${server.port}`, child: server.child };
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
  const { life, port } = await startSink({ profile: localDev, path: ":memory:" });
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

/** The names of the floors that a shape breaks, as `<service> <measure>` */
const brokenOf = (shape: TraceShape): string[] => traceShapeBreaks(shape, FLOORS).map((entry) => `${entry.service ?? "all"} ${entry.measure}`);

describe("the shape of real traces across two processes", () => {
  it("holds each floor: deep traces, traces across the services, no missing parent and a link from each job", async () => {
    const shape = await shapeOf("traced");
    expect(traceShapeBreaks(shape, FLOORS)).toEqual([]);
    expect(traceShapeGains(shape, FLOORS), "a value is better than its floor: raise the floor in FLOORS").toEqual([]);
    expect(shape.traces).toBe(2 * REQUESTS);
  }, 60_000);

  it("breaks the floors of the traces across services when the caller sends no traceparent", async () => {
    const shape = await shapeOf("bare");
    const broken = brokenOf(shape);
    // Each request and each job is two traces: front with 2 spans (no CLIENT span), back with 2 spans
    expect(shape.traces).toBe(4 * REQUESTS);
    expect(broken).toEqual(["all cross_service.traces", "front spans_per_trace.p50", "front cross_service.count", "back spans_per_trace.p50", "back cross_service.count"]);
  }, 60_000);

  it("breaks the floor of the orphans when the caller names a parent span that it does not export", async () => {
    const shape = await shapeOf("orphan");
    // front has no CLIENT span here, so each trace has 4 spans
    expect(brokenOf(shape)).toEqual(["front spans_per_trace.p50", "back spans_per_trace.p50", "back orphans.count"]);
  }, 60_000);

  it("breaks the floor of the linked spans when a job has no link to its request", async () => {
    expect(brokenOf(await shapeOf("unlinked"))).toEqual(["front linked.count"]);
  }, 60_000);

  it("breaks the floor of the dangling links when a job links to a span that no exporter sends", async () => {
    expect(brokenOf(await shapeOf("dangling"))).toEqual(["front dangling_links.count"]);
  }, 60_000);

  it("breaks the floor of the errors with no type when a failed span has no error.type", async () => {
    const shape = await shapeOf("untyped");
    expect(brokenOf(shape)).toEqual(["front untyped_errors.count"]);
    // Each request and each job has one failed span
    expect(shape.services.find((view) => view.service === "front")?.untypedErrors).toEqual({ count: 2 * REQUESTS, share: 1 });
  }, 60_000);
});
