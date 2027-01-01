// Each route of the lists of `./routes.ts` behind a fault proxy. A route with no case fails the first test, so a new route
// cannot come with no fault test. The faults are a plan of data. For each route: a slow and split stream gives the same
// result as a good one, a lost answer and a lost request body have one known effect on the store, and each request ends
// its span. A lost body is a fault of the client, so its status is 400.
import { request } from "node:http";
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { faultPlanOf, type Fault } from "@mark1russell7/rigor-chaos";
import { startFaultProxy } from "@mark1russell7/rigor-proxy";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { localDev } from "@mark1russell7/service";
import { SpanKind } from "@opentelemetry/api";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RECEIVER_ROUTES, type AlertingConfig, type AlertsView } from "./index.ts";
import type { GrafanaAnnotation } from "./annotations.ts";
import { logs, nanos, spanId, traceId, traces } from "./fixtures.test-util.ts";
import * as lists from "./routes.ts";
import type { ShapeRetirement } from "./shape-retire.ts";
import { routeCases } from "../test/route-cases.test-util.ts";
import { startSink, type StartedSink } from "../test/sink.test-util.ts";

const NOW = Date.UTC(2026, 11, 21, 12);
const MINUTE = 60_000;
const GRAFANA_WINDOW = `from=${String(NOW - 60 * MINUTE)}&to=${String(NOW)}`;

const ALERTING: AlertingConfig = {
  rules: [{ id: "errors", title: "Errors", query: { language: "promql", text: "errors_total", rangeMs: MINUTE, stepMs: MINUTE }, condition: { op: ">", threshold: 5 }, pendingMs: 0 }],
  contactPoints: [{ name: "phone", kind: "ntfy", settings: { topic: "sink" } }],
  policy: { contactPoint: "phone" },
};

/** The answer of one request, or the code of the error of its connection */
interface Outcome {
  readonly status: number | null;
  readonly body: string;
  readonly error: string | null;
}

/** This function sends one request on its own connection: a text as a form, and another body as JSON. It writes the body in two parts, so a fault can fall between them. */
const send = (port: number, method: string, path: string, body?: unknown): Promise<Outcome> =>
  new Promise((resolve) => {
    const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    const type = typeof body === "string" ? "application/x-www-form-urlencoded" : "application/json";
    const failed = (error: NodeJS.ErrnoException): void => resolve({ status: null, body: "", error: error.code ?? error.message });
    const req = request(
      { host: "127.0.0.1", port, method, path, agent: false, headers: body === undefined ? {} : { "content-type": type, "content-length": Buffer.byteLength(text) } },
      (res) => {
        const parts: Buffer[] = [];
        res.on("data", (part: Buffer) => parts.push(part));
        res.on("end", () => resolve({ status: res.statusCode ?? null, body: Buffer.concat(parts).toString("utf8"), error: null }));
        res.on("error", failed);
      },
    );
    req.on("error", failed);
    if (body === undefined) return void req.end();
    req.write(text.slice(0, 5));
    setTimeout(() => req.end(text.slice(5)), 30);
  });

type Action = Fault extends infer One ? (One extends Fault ? Omit<One, "connection"> : never) : never;

/** This function sends one request through a proxy with `faults`, and gives its outcome and the kinds of the faults that occurred. */
const through = async (sink: number, faults: readonly Action[], method: string, path: string, body?: unknown): Promise<Outcome & { readonly faults: readonly string[] }> => {
  const plan = faultPlanOf(faults.map((fault) => ({ ...fault, connection: 0 }) as Fault));
  const proxy = await startFaultProxy({ target: { port: sink }, plan, protocol: "http" });
  try {
    const outcome = await send(proxy.port, method, path, body);
    return { ...outcome, faults: proxy.records.map((record) => record.kind).toSorted() };
  } finally {
    await proxy.close();
  }
};

/** Both streams go out late, and each head goes out in parts */
const SLOW: readonly Action[] = [
  { direction: "up", at: { frame: 0 }, kind: "split", pieces: 3, gapMs: 5 },
  { direction: "up", at: { frame: 0 }, kind: "delay", ms: 20, forMs: 1000 },
  { direction: "down", at: { frame: 0 }, kind: "split", pieces: 3, gapMs: 5 },
];
/** The sink gets the request, and the client gets a reset in place of the answer */
const ANSWER_LOST: readonly Action[] = [{ direction: "down", at: { frame: 0 }, kind: "reset" }];
/** The sink gets the head and the first part of the body, then a reset */
const BODY_LOST: readonly Action[] = [{ direction: "up", at: { frame: 2 }, kind: "reset" }];

let sink: StartedSink;
let capture: ReturnType<typeof captureTelemetry>;
let telemetry: ReturnType<typeof startNodeContext>;
/** The hook of the notes and of the silences waits this long: a token check over a network is not instant */
let hookMs = 0;
const principal = async (): Promise<{ id: string; via: string }> => {
  if (hookMs > 0) await new Promise((resolve) => setTimeout(resolve, hookMs));
  return { id: "ana", via: "test" };
};

const direct = async <T>(path: string): Promise<T> => JSON.parse((await send(sink.port, "GET", path)).body) as T;
const notes = async (): Promise<readonly string[]> =>
  (await direct<GrafanaAnnotation[]>(`/api/annotations?${GRAFANA_WINDOW}`)).filter((a) => a.id !== 0).map((a) => a.text).toSorted();
const silences = async (): Promise<readonly string[]> => (await direct<AlertsView>("/api/alerts")).silences.map((s) => `${s.comment ?? ""}:${s.active ? "active" : "ended"}`).toSorted();
const retired = async (): Promise<readonly string[]> => (await direct<ShapeRetirement[]>("/api/trace-shape/retired")).map((one) => one.service).toSorted();
/** The exports that the store did not keep, over all signals: `refused` is a fault of the client, `failed` is an error of the sink */
const lostExports = async (): Promise<{ readonly refused: number; readonly failed: number }> => {
  const { readings } = await direct<{ readings: readonly { series: string; value: number }[] }>("/api/metrics");
  const count = (outcome: string): number =>
    readings.filter((one) => one.series.startsWith("otel_sink.intake.exports{") && one.series.includes(`outcome="${outcome}"`)).reduce((sum, one) => sum + one.value, 0);
  return { refused: count("refused"), failed: count("failed") };
};

const note = (text: string): unknown => ({ time: NOW - 5 * MINUTE, text });
const silence = (comment: string): unknown => ({ matchers: [{ label: "service", op: "=", value: "api" }], endsMs: NOW + MINUTE, comment });
const addedNote = async (text: string): Promise<string> => String((JSON.parse((await send(sink.port, "POST", "/api/annotations", note(text))).body) as { id: number }).id);
const addedSilence = async (comment: string): Promise<string> => (JSON.parse((await send(sink.port, "POST", "/api/alerts/silences", silence(comment))).body) as { id: string }).id;

/** The routes of each list of `./routes.ts`, so a new list also needs its cases */
const ROUTES: readonly string[] = Object.values(lists).flat();

/** One write: its request for a record that `prepare` made, and the records of the store before and after it */
interface Write {
  readonly prepare: (name: string) => Promise<string>;
  readonly request: (name: string, id: string) => readonly [method: string, path: string, body?: unknown];
  readonly state: () => Promise<readonly string[]>;
  readonly before: (name: string) => readonly string[];
  readonly after: (name: string) => readonly string[];
}
const nothing = (): Promise<string> => Promise.resolve("");
const WRITES = {
  "POST /api/annotations": { prepare: nothing, request: (name) => ["POST", "/api/annotations", note(name)], state: notes, before: () => [], after: (name) => [name] },
  "PUT /api/annotations/{id}": { prepare: addedNote, request: (name, id) => ["PUT", `/api/annotations/${id}`, note(`${name} new`)], state: notes, before: (name) => [name], after: (name) => [`${name} new`] },
  "PATCH /api/annotations/{id}": { prepare: addedNote, request: (name, id) => ["PATCH", `/api/annotations/${id}`, { text: `${name} new` }], state: notes, before: (name) => [name], after: (name) => [`${name} new`] },
  "DELETE /api/annotations/{id}": { prepare: addedNote, request: (_name, id) => ["DELETE", `/api/annotations/${id}`], state: notes, before: (name) => [name], after: () => [] },
  "POST /api/alerts/silences": { prepare: nothing, request: (name) => ["POST", "/api/alerts/silences", silence(name)], state: silences, before: () => [], after: (name) => [`${name}:active`] },
  "DELETE /api/alerts/silences/{id}": { prepare: addedSilence, request: (_name, id) => ["DELETE", `/api/alerts/silences/${id}`], state: silences, before: (name) => [`${name}:active`], after: (name) => [`${name}:ended`] },
  "POST /api/trace-shape/retired": { prepare: nothing, request: (name) => ["POST", "/api/trace-shape/retired", { service: name, reason: "it ended" }], state: retired, before: () => [], after: (name) => [name] },
} as const satisfies Readonly<Record<string, Write>>;

/** Each route that writes nothing, with its request. The same request with no fault gives the answer to compare with. */
const READS = Object.entries(routeCases(NOW)).filter(([route]) => !(route in WRITES));

/** The reads with no record in the store of this test. No other read gives an empty list. */
const NO_RECORDS: readonly string[] = ["GET /api/points", "GET /api/slo", "GET /api/trace-shape/retired", "GET /api/profiles", "GET /api/echo"];

/** The records of a write with the name `name`, from all the records of the store */
const stateOf = async (write: Write, name: string): Promise<readonly string[]> => (await write.state()).filter((record) => record.startsWith(name));

/** The status of each SERVER span of a route, in the order of the ends of the spans */
const statusesOf = async (route: string): Promise<readonly unknown[]> =>
  (await capture.spans()).filter((span) => span.kind === SpanKind.SERVER && span.name === route).map((span) => span.attributes["http.response.status_code"]);

/** This function waits until the route has `count` SERVER spans, for at most 3 s, and gives their statuses. */
const settled = async (route: string, count: number): Promise<readonly unknown[]> => {
  const deadline = Date.now() + 3000;
  while ((await statusesOf(route)).length < count && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  return statusesOf(route);
};

describe("the routes of the sink behind a fault proxy", () => {
  beforeAll(async () => {
    capture = captureTelemetry({ sdk: "external" });
    telemetry = startNodeContext({ serviceName: "otel-sink", env: {}, spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })] });
    sink = await startSink({ profile: localDev, path: ":memory:", now: () => NOW, alerting: ALERTING, noteWriter: principal, silenceWriter: principal });
    const calls = traces([
      { trace: 1, span: 1, name: "GET /", kind: 3, startMs: NOW - 10 * MINUTE, durationMs: 20, service: "web" },
      { trace: 1, span: 2, parent: 1, name: "GET /", kind: 2, startMs: NOW - 10 * MINUTE, durationMs: 10, service: "api" },
    ]);
    expect((await send(sink.port, "POST", "/v1/traces", calls)).status).toBe(200);
    const deploy = logs([{ timeMs: NOW - 20 * MINUTE, severity: 9, body: "api deployed", eventName: "deploy.api" }, { timeMs: NOW - 2 * MINUTE, severity: 9, body: "api ready" }], "api");
    expect((await send(sink.port, "POST", "/v1/logs", deploy)).status).toBe(200);
    // The PromQL reads of the cases read this point and its exemplar
    const time = nanos(NOW - MINUTE);
    const point = { timeUnixNano: time, asDouble: 1, exemplars: [{ timeUnixNano: time, asDouble: 1, traceId: traceId(1), spanId: spanId(2) }] };
    const resource = { attributes: [{ key: "service.name", value: { stringValue: "api" } }] };
    const up = { resourceMetrics: [{ resource, scopeMetrics: [{ metrics: [{ name: "up", gauge: { dataPoints: [point] } }] }] }] };
    expect((await send(sink.port, "POST", "/v1/metrics", up)).status).toBe(200);
  });

  afterAll(async () => {
    await sink.life.shutdown("the test ended");
    await telemetry.shutdown();
  });

  beforeEach(() => {
    hookMs = 0;
  });

  it("has a case for each route of each list, and no other case", () => {
    expect([...READS.map(([route]) => route), ...Object.keys(WRITES)].toSorted()).toEqual([...ROUTES].toSorted());
  });

  it.each(READS)("%s gives the same answer over a slow and split stream, and stays in service after a lost answer", async (route, { path }) => {
    const [method = ""] = route.split(" ");
    const good = await send(sink.port, method, path);
    expect(good).toMatchObject({ status: 200, error: null });
    if (NO_RECORDS.includes(route)) expect(["[]", "echo"]).toContain(good.body);
    else {
      expect(good.body.length, good.body).toBeGreaterThan(20);
      // An empty answer of Prometheus has an envelope, so its length shows nothing
      expect(good.body).not.toMatch(/"(?:data|result|series|exemplars)":\[\]/);
    }
    const spans = (await statusesOf(route)).length;
    expect(await through(sink.port, SLOW, method, path)).toEqual({ ...good, faults: ["delay", "split", "split"] });
    expect(await through(sink.port, ANSWER_LOST, method, path)).toEqual({ status: null, body: "", error: "ECONNRESET", faults: ["reset"] });
    expect(await send(sink.port, method, path)).toEqual(good);
    expect((await settled(route, spans + 3)).slice(spans)).toEqual([200, 200, 200]);
  });

  it.each(Object.entries<Write>(WRITES))("%s writes one time over a slow and split stream, and also when its answer is lost", async (route, write) => {
    for (const [name, faults, status] of [["slow", SLOW, 200], ["lost", ANSWER_LOST, null]] as const) {
      const id = await write.prepare(`${route} ${name}`);
      const spans = (await statusesOf(route)).length;
      expect(await stateOf(write, `${route} ${name}`)).toEqual(write.before(`${route} ${name}`));
      const outcome = await through(sink.port, faults, ...write.request(`${route} ${name}`, id));
      expect([outcome.status, outcome.faults.length]).toEqual([status, faults.length]);
      expect((await settled(route, spans + 1)).slice(spans)).toEqual([200]);
      expect(await stateOf(write, `${route} ${name}`)).toEqual(write.after(`${route} ${name}`));
    }
  });

  it.each(lists.GRAFANA_ROUTES.filter((route) => route.startsWith("POST ")))("%s gives the status 400 when its form is lost, and the request ends", async (route) => {
    const path = route.slice("POST ".length);
    const form = `query=up&match[]=up&time=${String(NOW / 1000)}&start=${String(NOW / 1000 - 60)}&end=${String(NOW / 1000)}&step=60`;
    expect((await send(sink.port, "POST", path, form)).status).toBe(200);
    const spans = (await statusesOf(route)).length;
    expect(await through(sink.port, BODY_LOST, "POST", path, form)).toEqual({ status: null, body: "", error: "ECONNRESET", faults: ["reset"] });
    expect((await settled(route, spans + 1)).slice(spans)).toEqual([400]);
  });

  it.each(RECEIVER_ROUTES)("%s counts an export with a lost body as refused, not as an error of the sink", async (route) => {
    const before = await lostExports();
    expect(await through(sink.port, BODY_LOST, "POST", route.slice("POST ".length), { resource: "a body of more than five characters" })).toEqual({ status: null, body: "", error: "ECONNRESET", faults: ["reset"] });
    const deadline = Date.now() + 3000;
    let after = await lostExports();
    while (after.refused + after.failed === before.refused + before.failed && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      after = await lostExports();
    }
    expect(after).toEqual({ refused: before.refused + 1, failed: before.failed });
  });

  /** The writes that wait for a request hook before they read the body. The retire has no hook. */
  const HOOKED: readonly string[] = [...lists.ANNOTATION_ROUTES, ...lists.SILENCE_ROUTES];
  const withBody = Object.entries<Write>(WRITES).filter(([route]) => !route.startsWith("DELETE"));
  it.each(withBody.flatMap(([route, write]) => (HOOKED.includes(route) ? [0, 60] : [0]).map((wait) => [route, wait, write] as const)))(
    "%s writes nothing when its body is lost, with a hook of %i ms, and the request ends",
    async (route, wait, write) => {
      const name = `${route} cut ${String(wait)}`;
      const id = await write.prepare(name);
      const spans = (await statusesOf(route)).length;
      hookMs = wait;
      const outcome = await through(sink.port, BODY_LOST, ...write.request(name, id));
      expect(outcome).toEqual({ status: null, body: "", error: "ECONNRESET", faults: ["reset"] });
      // A request with no end has no span, holds its memory, and holds the stop of the service
      expect((await settled(route, spans + 1)).slice(spans)).toEqual([400]);
      hookMs = 0;
      expect(await stateOf(write, name)).toEqual(write.before(name));
    },
  );
});
