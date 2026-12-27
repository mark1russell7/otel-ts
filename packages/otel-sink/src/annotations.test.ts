import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { localDev } from "@mark1russell7/service";
import { SpanKind } from "@opentelemetry/api";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  addNote,
  annotationOfEvent,
  annotations,
  annotationWindowProblems,
  changeNote,
  deleteNote,
  grafanaAnnotationOf,
  grafanaAnnotationWindow,
  ALERT_EVENT_NAMES,
  MAX_KINDS,
  MAX_NOTE_TEXT,
  NOTE_KIND,
  readNote,
  safeUrl,
  type AnnotationWindow,
  type GrafanaAnnotation,
  type NoteInput,
} from "./annotations.ts";
import { ALERT_ATTRIBUTES, ALERT_SERVICE, ALERT_STATE_EVENT, alertEngine } from "./alerting.ts";
import { annotationRouteOf, type NoteWriter } from "./api.ts";
import { differences, fixture, logs, type LogSpec } from "./fixtures.test-util.ts";
import { grafanaRouteOf } from "./grafana.ts";
import { declare } from "./index.ts";
import { logRows, type PointRow } from "./otlp.ts";
import { ANNOTATION_ROUTES, QUERY_ROUTES } from "./routes.ts";
import { openStore, type Store } from "./store.ts";
import { startSink } from "../test/sink.test-util.ts";

const NOW = Date.UTC(2026, 11, 21, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The event records of the fixture: a deploy with a region and a link, a CI run, a restart of another service, an alert and a plain log */
const RECORDS: readonly (LogSpec & { readonly service?: string })[] = [
  {
    timeMs: NOW - 50 * MINUTE,
    severity: 9,
    body: "site 1.4.2 deployed",
    eventName: "deploy.site",
    attributes: { "annotation.time_end": String(NOW - 48 * MINUTE), "annotation.url": "https://example.com/deploys/7", "annotation.tags": "site, prod" },
  },
  { timeMs: NOW - 40 * MINUTE, severity: 9, body: "", eventName: "ci.run", attributes: { "cicd.pipeline.run.url.full": "https://ci.example.com/runs/9" } },
  { timeMs: NOW - 30 * MINUTE, severity: 13, body: "api restarted", eventName: "restart.service", service: "worker" },
  { timeMs: NOW - 20 * MINUTE, severity: 17, body: "disk full", eventName: "alert.fired", attributes: { "annotation.url": "javascript:alert(1)" } },
  { timeMs: NOW - 10 * MINUTE, severity: 9, body: "GET / 200" },
];

const fill = (store: Store): void => {
  for (const service of ["api", "worker"])
    store.insert({ logs: logRows(logs(RECORDS.filter((r) => (r.service ?? "api") === service), service)) });
};

const WINDOW: AnnotationWindow = { sinceMs: NOW - HOUR, untilMs: NOW, limit: 100 };

describe("the events of the charts", () => {
  let store: Store;
  beforeAll(() => {
    store = openStore(":memory:");
    fill(store);
    addNote(store.db, { timeMs: NOW - 45 * MINUTE, text: "load test starts", tags: ["test"], login: "ana" }, NOW - 44 * MINUTE);
    // A region that starts before the window and ends in it
    addNote(store.db, { timeMs: NOW - 2 * HOUR, timeEndMs: NOW - 55 * MINUTE, text: "freeze" }, NOW);
    // A note out of the window
    addNote(store.db, { timeMs: NOW - 3 * HOUR, text: "old" }, NOW);
  });
  afterAll(() => store.close());

  it("gives the event records and the notes of the window, the newest first, with marks, regions, tags and links", () => {
    const answer = annotations(store.db, WINDOW);
    expect(answer.annotations.map((a) => [a.kind, a.timeMs - NOW, a.timeEndMs === null ? null : a.timeEndMs - NOW])).toEqual([
      ["alert.fired", -20 * MINUTE, null],
      ["restart.service", -30 * MINUTE, null],
      ["ci.run", -40 * MINUTE, null],
      [NOTE_KIND, -45 * MINUTE, null],
      ["deploy.site", -50 * MINUTE, -48 * MINUTE],
      [NOTE_KIND, -2 * HOUR, -55 * MINUTE],
    ]);
    const [alert, restart, ci, note, deploy] = answer.annotations;
    expect(deploy).toMatchObject({ text: "site 1.4.2 deployed", tags: ["deploy.site", "site", "prod"], url: "https://example.com/deploys/7", service: "api", id: null });
    // A record with no body shows its event name, and the link of a CI run is its URL of the semantic conventions.
    expect(ci).toMatchObject({ text: "ci.run", url: "https://ci.example.com/runs/9" });
    expect(restart?.service).toBe("worker");
    // A link that is not http or https is no link.
    expect(alert?.url).toBeNull();
    expect(note).toMatchObject({ text: "load test starts", tags: [NOTE_KIND, "test"], login: "ana", service: null });
    expect(typeof note?.id).toBe("number");
    expect(answer.kinds).toEqual([
      { kind: "note", count: 2 },
      { kind: "alert.fired", count: 1 },
      { kind: "ci.run", count: 1 },
      { kind: "deploy.site", count: 1 },
      { kind: "restart.service", count: 1 },
    ]);
    expect(answer.truncated).toBe(false);
  });

  it("filters by the event names, the service, the tags and the notes, and counts the kinds past the limit", () => {
    const kinds = (window: Partial<AnnotationWindow>): string[] => annotations(store.db, { ...WINDOW, ...window }).annotations.map((a) => a.kind);
    expect(kinds({ names: ["deploy.*", "ci.run"], notes: false })).toEqual(["ci.run", "deploy.site"]);
    expect(kinds({ service: "worker", notes: false })).toEqual(["restart.service"]);
    // A note has no service: the service filter keeps it.
    expect(kinds({ service: "worker", names: ["none"] })).toEqual([NOTE_KIND, NOTE_KIND]);
    expect(kinds({ tags: ["site", "prod"] })).toEqual(["deploy.site"]);
    expect(kinds({ tags: ["test", "prod"], matchAny: true })).toEqual([NOTE_KIND, "deploy.site"]);
    expect(kinds({ tags: ["test", "prod"] })).toEqual([]);
    const two = annotations(store.db, { ...WINDOW, limit: 2 });
    expect(two.annotations).toHaveLength(2);
    expect(two.truncated).toBe(true);
    expect(two.kinds.reduce((sum, k) => sum + k.count, 0)).toBe(6);
  });

  it("gives a chart of a service the state history of the alerts of that service", async () => {
    const store = openStore(":memory:");
    try {
      const point = (service: string, value: number): PointRow => ({ timeNs: BigInt(NOW - MINUTE) * 1_000_000n, service, metric: "queue_depth", attributes: "{}", value, histogram: null });
      store.insert({ points: [point("api", 10), point("worker", 1), point("billing", 20)] });
      const engine = alertEngine(
        {
          rules: [{ id: "queue-deep", title: "The queue is deep", query: { language: "promql", text: "queue_depth", rangeMs: MINUTE, stepMs: MINUTE }, condition: { op: ">", threshold: 5 }, pendingMs: MINUTE }],
          contactPoints: [{ name: "phone", kind: "ntfy" }],
          policy: { contactPoint: "phone" },
        },
        () => store,
        {},
      );
      for (const at of [0, 1, 2]) await engine.tick(NOW + at * MINUTE);
      const read = (window: Partial<AnnotationWindow>) => annotations(store.db, { ...WINDOW, untilMs: NOW + HOUR, ...window });
      const states = (service: string): string[] => read({ service, names: [ALERT_STATE_EVENT] }).annotations.map((a) => String(a.attributes[ALERT_ATTRIBUTES.state]));
      expect(states("api")).toEqual(["alerting", "pending"]);
      expect(states("billing")).toEqual(["alerting", "pending"]);
      expect(states("worker")).toEqual([]);
      // The records keep the service of the sink, and its own charts have each of them one time.
      expect(new Set(read({ service: "api" }).annotations.map((a) => a.service))).toEqual(new Set([ALERT_SERVICE]));
      expect(states(ALERT_SERVICE)).toHaveLength(4);
      expect(read({ service: "api" }).kinds).toEqual(ALERT_EVENT_NAMES.map((kind) => ({ kind, count: kind === ALERT_STATE_EVENT ? 2 : 1 })));
    } finally {
      store.close();
    }
  });

  it("gives a chart of a service no alert record of another sender, and reads past labels that are not JSON", () => {
    const store = openStore(":memory:");
    try {
      const record = (labels: string): LogSpec => ({ timeMs: NOW - MINUTE, severity: 13, body: "alert", eventName: ALERT_STATE_EVENT, attributes: { [ALERT_ATTRIBUTES.labels]: labels } });
      store.insert({ logs: [...logRows(logs([record('{"service":"api"}')], "other")), ...logRows(logs([record("{service"), record('["api"]'), { ...record(""), attributes: {} }], ALERT_SERVICE))] });
      expect(annotations(store.db, { ...WINDOW, service: "api" }).annotations).toEqual([]);
      expect(annotations(store.db, { ...WINDOW, service: "other" }).annotations).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("gives a chart of a service no other event of the sink with the labels of an alert", () => {
    const store = openStore(":memory:");
    try {
      const record = (eventName: string): LogSpec => ({ timeMs: NOW - MINUTE, severity: 9, body: "", eventName, attributes: { [ALERT_ATTRIBUTES.labels]: '{"service":"api"}' } });
      store.insert({ logs: logRows(logs([record("deploy.site"), record(ALERT_STATE_EVENT)], ALERT_SERVICE)) });
      expect(annotations(store.db, { ...WINDOW, service: "api" }).kinds).toEqual([{ kind: ALERT_STATE_EVENT, count: 1 }]);
    } finally {
      store.close();
    }
  });

  it("reads the events of a service through the index of the service and the index of the event names", () => {
    const store = openStore(":memory:");
    try {
      const prepare = vi.spyOn(store.db, "prepare");
      annotations(store.db, { ...WINDOW, service: "api" });
      const reads = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("event_name IS NOT NULL"));
      prepare.mockRestore();
      expect(reads).toHaveLength(2);
      for (const sql of reads) {
        const plan = store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((row) => String(row["detail"]));
        expect(plan).toContainEqual(expect.stringContaining("SEARCH logs USING INDEX logs_service_time (service=? AND time_ns>?"));
        expect(plan).toContainEqual(expect.stringContaining("SEARCH logs USING INDEX logs_event_time (event_name=? AND time_ns>?"));
        expect(plan).not.toContain("SCAN logs");
      }
    } finally {
      store.close();
    }
  });

  it("refuses a bad window", () => {
    expect(annotationWindowProblems({ ...WINDOW, names: ["a*b"] })).toEqual(["name must be an event name, or a prefix with a last *"]);
    expect(annotationWindowProblems({ ...WINDOW, limit: 0 })).toHaveLength(1);
    expect(annotationWindowProblems({ ...WINDOW, names: Array.from({ length: 33 }, () => "x") })).toEqual(["name must have at most 32 patterns"]);
  });
});

describe("the notes", () => {
  it("adds, changes and deletes a note, and a patch keeps the fields that it does not give", () => {
    const store = openStore(":memory:");
    try {
      const id = addNote(store.db, { timeMs: NOW - MINUTE, text: "first" }, NOW);
      expect(changeNote(store.db, id, { text: "second", tags: ["x"] }, NOW + 1)).toBe(true);
      expect(changeNote(store.db, id, { timeEndMs: NOW + MINUTE }, NOW + 2)).toBe(true);
      const [note] = annotations(store.db, WINDOW).annotations;
      expect(note).toMatchObject({ id, text: "second", tags: [NOTE_KIND, "x"], timeMs: NOW - MINUTE, timeEndMs: NOW + MINUTE, createdMs: NOW, updatedMs: NOW + 2 });
      // An end before the start gives a mark.
      changeNote(store.db, id, { timeEndMs: NOW - HOUR }, NOW + 3);
      expect(annotations(store.db, WINDOW).annotations[0]?.timeEndMs).toBeNull();
      expect(changeNote(store.db, id + 1, { text: "x" }, NOW)).toBe(false);
      expect(deleteNote(store.db, id)).toBe(true);
      expect(deleteNote(store.db, id)).toBe(false);
      expect(annotations(store.db, WINDOW).annotations).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("reads the body of a note and refuses a bad field", () => {
    expect(readNote({ time: 5, text: "a", tags: [" b ", "b"], timeEnd: 0 }, false)).toEqual({ note: { timeMs: 5, text: "a", tags: ["b"], timeEndMs: null } });
    expect(readNote({ text: "a" }, true)).toEqual({ note: { text: "a" } });
    expect(readNote({ text: "a" }, false)).toEqual({ problems: ["time must be a time in milliseconds from 0"] });
    expect(readNote({ time: 5, text: " " }, false)).toEqual({ problems: [`text must have from 1 to ${MAX_NOTE_TEXT} characters`] });
    expect(readNote({ time: 5, timeEnd: 4, text: "a" }, false)).toEqual({ problems: ["timeEnd must not be before time"] });
    expect(readNote({ time: 5, text: "a", tags: "b" }, false)).toEqual({ problems: ["tags must be a list of at most 16 texts of 1 to 100 characters"] });
    expect(readNote([], false)).toEqual({ problems: ["the body must be a JSON object"] });
    // The login of a note comes from the request hook of the sink, not from the body.
    expect(readNote({ time: 5, text: "a", login: "somebody" }, false)).toEqual({ note: { timeMs: 5, text: "a" } });
  });

  it("gives back each note that it reads, with the same fields (property)", () => {
    const store = openStore(":memory:");
    try {
      const property = fc.property(
        fc.record({
          time: fc.integer({ min: NOW - HOUR, max: NOW - 1 }),
          length: fc.option(fc.integer({ min: 1, max: HOUR }), { nil: undefined }),
          text: fc.string({ minLength: 1, maxLength: 80 }).filter((t) => t.trim() !== ""),
          tags: fc.uniqueArray(fc.string({ minLength: 1, maxLength: 12 }).filter((t) => t.trim() === t && t !== ""), { maxLength: 4 }),
        }),
        (body) => {
          const read = readNote({ time: body.time, ...(body.length === undefined ? {} : { timeEnd: body.time + body.length }), text: body.text, tags: body.tags }, false);
          if (!("note" in read)) return false;
          const id = addNote(store.db, read.note as NoteInput, NOW);
          const found = annotations(store.db, { ...WINDOW, untilMs: NOW + HOUR }).annotations.find((a) => a.id === id);
          deleteNote(store.db, id);
          return (
            found !== undefined &&
            found.timeMs === body.time &&
            found.timeEndMs === (body.length === undefined ? null : body.time + body.length) &&
            found.text === body.text &&
            JSON.stringify(found.tags) === JSON.stringify([...new Set([NOTE_KIND, ...body.tags])])
          );
        },
      );
      for (const seed of seedsFrom(process.env["SEED"], [seedOf("otel-sink: a note round trip")])) fc.assert(property, { seed, numRuns: 200 });
    } finally {
      store.close();
    }
  });
});

describe("the count of the kinds", () => {
  it("gives at most MAX_KINDS kinds of event records, the largest counts first, and the notes", () => {
    const store = openStore(":memory:");
    try {
      const specs: LogSpec[] = Array.from({ length: MAX_KINDS + 5 }, (_, i) => ({ timeMs: NOW - MINUTE - i, severity: 9, body: "x", eventName: `kind.${String(i).padStart(3, "0")}` }));
      // The kind 0 has two records, so it has the largest count.
      specs.push({ timeMs: NOW - 2 * MINUTE, severity: 9, body: "x", eventName: "kind.000" });
      store.insert({ logs: logRows(logs(specs, "api")) });
      addNote(store.db, { timeMs: NOW - MINUTE, text: "x" }, NOW);
      const answer = annotations(store.db, WINDOW);
      expect(answer.kinds.filter((k) => k.kind !== NOTE_KIND)).toHaveLength(MAX_KINDS);
      expect(answer.kinds[0]).toEqual({ kind: "kind.000", count: 2 });
      expect(answer.kinds).toContainEqual({ kind: NOTE_KIND, count: 1 });
    } finally {
      store.close();
    }
  });
});

describe("the link of an event", () => {
  it("keeps only http and https URLs", () => {
    expect(safeUrl("https://a.example/x?y=1")).toBe("https://a.example/x?y=1");
    expect(safeUrl("http://127.0.0.1:8080/a/")).toBe("http://127.0.0.1:8080/a/");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "/relative", "", 5, null]) expect(safeUrl(bad), String(bad)).toBeNull();
    const event = annotationOfEvent({ timeMs: 1, service: "a", body: null, traceId: null, spanId: null, eventName: "x", attributes: { "url.full": "file:///etc/passwd", "cicd.pipeline.run.url.full": "https://ci/1" } });
    expect(event.url).toBe("https://ci/1");
  });
});

describe("the annotations API of Grafana", () => {
  it("has the shape of the documented example", () => {
    const store = openStore(":memory:");
    try {
      fill(store);
      addNote(store.db, { timeMs: NOW - 45 * MINUTE, text: "load test", login: "ana" }, NOW);
      const window = grafanaAnnotationWindow(new URLSearchParams({ from: String(NOW - HOUR), to: String(NOW) }), NOW);
      const body = annotations(store.db, window).annotations.map(grafanaAnnotationOf);
      const example = fixture("annotations");
      expect(differences(body, example.body, false)).toEqual([]);
      expect(body.find((a) => a.data.kind === "deploy.site")).toMatchObject({ id: 0, timeEnd: NOW - 48 * MINUTE, tags: ["deploy.site", "site", "prod"] });
      expect(body.find((a) => a.data.kind === NOTE_KIND)).toMatchObject({ login: "ana", created: NOW, timeEnd: NOW - 45 * MINUTE });
    } finally {
      store.close();
    }
  });

  it("reads the window of Grafana: from, to, limit, tags, matchAny and type", () => {
    const params = new URLSearchParams("from=10&to=20&limit=5000&tags=a&tags=b&matchAny=true&type=alert");
    expect(grafanaAnnotationWindow(params, NOW)).toEqual({ sinceMs: 10, untilMs: 20, limit: 1000, tags: ["a", "b"], matchAny: true, names: ["otel_sink.alert.state", "otel_sink.alert.notification"], notes: false });
    expect(grafanaAnnotationWindow(new URLSearchParams(), NOW)).toEqual({ sinceMs: NOW - HOUR, limit: 100 });
  });

  it("gives the alert records of the alert rules for type=alert, with their states", () => {
    const store = openStore(":memory:");
    try {
      const alert = { severity: 13, body: "cpu high firing", attributes: { "otel_sink.alert.state": "firing", "otel_sink.alert.previous": "pending" } };
      store.insert({
        logs: logRows(
          logs([
            { timeMs: NOW - 5 * MINUTE, eventName: "otel_sink.alert.state", ...alert },
            { timeMs: NOW - 4 * MINUTE, severity: 13, body: "cpu high", eventName: "otel_sink.alert.notification" },
            { timeMs: NOW - 3 * MINUTE, severity: 17, body: "a record of another producer", eventName: "alert.fired" },
          ]),
        ),
      });
      addNote(store.db, { timeMs: NOW - 2 * MINUTE, text: "a note is no alert" }, NOW);
      const window = grafanaAnnotationWindow(new URLSearchParams({ from: String(NOW - HOUR), to: String(NOW), type: "alert" }), NOW);
      const body = annotations(store.db, window).annotations.map(grafanaAnnotationOf);
      expect(body.map((a) => a.data.kind)).toEqual(["otel_sink.alert.notification", "otel_sink.alert.state"]);
      expect(ALERT_EVENT_NAMES).toEqual(["otel_sink.alert.state", "otel_sink.alert.notification"]);
      expect(body[1]).toMatchObject({ newState: "firing", prevState: "pending" });
      expect(body[0]).toMatchObject({ newState: "", prevState: "" });
    } finally {
      store.close();
    }
  });

  it("matches the routes, and no Grafana API or query route takes them", () => {
    expect(annotationRouteOf("GET", "/api/annotations")?.route).toBe("GET /api/annotations");
    expect(annotationRouteOf("PATCH", "/api/annotations/12")).toEqual({ route: "PATCH /api/annotations/{id}", id: "12" });
    expect(annotationRouteOf("GET", "/api/annotations/12")).toBeNull();
    expect(annotationRouteOf("PUT", "/api/annotations")).toBeNull();
    for (const route of ANNOTATION_ROUTES) {
      const [method, path] = route.replace("{id}", "3").split(" ") as [string, string];
      expect(grafanaRouteOf(method, path), route).toBeNull();
      expect(QUERY_ROUTES as readonly string[]).not.toContain(route);
    }
  });
});

describe("the telemetry of the events of the charts", () => {
  it("gives each read and each write of a note a span with the names of the semantic conventions", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      const store = openStore(":memory:");
      fill(store);
      annotations(store.db, WINDOW);
      const id = addNote(store.db, { timeMs: NOW, text: "x" }, NOW);
      deleteNote(store.db, id);
      store.close();
      const spans = await capture.spans();
      const read = spans.find((span) => span.name === "SELECT annotations");
      expect(read?.kind).toBe(SpanKind.CLIENT);
      expect(read?.attributes).toMatchObject({
        "db.system.name": "sqlite",
        "db.operation.name": "SELECT",
        "db.collection.name": "annotations",
        "otel_sink.annotations.count": 4,
        "otel_sink.annotations.kinds": 4,
        "otel_sink.annotations.truncated": false,
      });
      expect(spans.find((span) => span.name === "INSERT notes")?.attributes["otel_sink.annotation.id"]).toBe(id);
      expect(spans.find((span) => span.name === "DELETE notes")?.attributes["otel_sink.annotation.id"]).toBe(id);
    } finally {
      unregister();
    }
  });
});

describe("the events of the charts over HTTP", () => {
  let port = 0;
  let life: Awaited<ReturnType<ReturnType<typeof declare>["run"]>> | undefined;
  const url = (path: string): string => `http://127.0.0.1:${String(port)}${path}`;
  /** The test user of a request: `ana` writes each change, `bob` only adds, and a request with no user writes nothing. */
  const send = (method: string, path: string, body?: unknown, type = "application/json", user: string | null = "ana"): Promise<Response> =>
    fetch(url(path), {
      method,
      headers: { ...(user === null ? {} : { "x-test-user": user }), ...(body === undefined ? {} : { "content-type": type }) },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
  const noteWriter: NoteWriter = (req, action) => {
    const user = req.headers["x-test-user"];
    if (user === "ana" || (user === "bob" && action === "add")) return { id: user, via: "test" };
    return null;
  };

  beforeAll(async () => {
    ({ life, port } = await startSink({ profile: localDev, path: ":memory:", now: () => NOW, noteWriter }));
    const sent = await send("POST", "/v1/logs", logs(RECORDS.filter((r) => r.service === undefined)));
    expect(sent.status).toBe(200);
  });

  afterAll(async () => {
    await life?.shutdown("the test ended");
  });

  it("adds, reads, changes and deletes a note through the annotations API", async () => {
    const added = await send("POST", "/api/annotations", { time: NOW - 5 * MINUTE, text: "a note", tags: ["mine"] });
    expect(added.status).toBe(200);
    const { id, message } = (await added.json()) as { id: number; message: string };
    expect(message).toBe("Annotation added");
    const read = async (): Promise<GrafanaAnnotation[]> => (await (await send("GET", `/api/annotations?from=${String(NOW - HOUR)}&to=${String(NOW)}`)).json()) as GrafanaAnnotation[];
    expect((await read()).find((a) => a.id === id)).toMatchObject({ text: "a note", tags: [NOTE_KIND, "mine"] });
    expect((await send("PATCH", `/api/annotations/${String(id)}`, { text: "changed" })).status).toBe(200);
    expect((await send("PUT", `/api/annotations/${String(id)}`, { time: NOW - 6 * MINUTE, timeEnd: NOW - 4 * MINUTE, text: "full" })).status).toBe(200);
    expect((await read()).find((a) => a.id === id)).toMatchObject({ text: "full", time: NOW - 6 * MINUTE, timeEnd: NOW - 4 * MINUTE, tags: [NOTE_KIND, "mine"] });
    const events = (await (await send("GET", `/api/chart-events?since=${String(NOW - HOUR)}&until=${String(NOW)}&name=deploy.*,ci.*`)).json()) as { annotations: { kind: string }[] };
    expect(events.annotations.map((a) => a.kind)).toEqual([NOTE_KIND, "ci.run", "deploy.site"]);
    expect((await send("DELETE", `/api/annotations/${String(id)}`)).status).toBe(200);
    expect((await send("DELETE", `/api/annotations/${String(id)}`)).status).toBe(404);
    expect((await read()).some((a) => a.id === id)).toBe(false);
  });

  it("refuses a body of another type, a bad note, an event id and a bad window", async () => {
    // A form or a text body would pass a page of another origin with no preflight: the sink refuses it.
    expect((await send("POST", "/api/annotations", JSON.stringify({ time: 1, text: "x" }), "text/plain")).status).toBe(415);
    // The rest of a large body goes, and the client reads the refusal.
    expect((await send("POST", "/api/annotations", JSON.stringify({ time: 1, text: "x".repeat(200_000) }))).status).toBe(413);
    const bad = await send("POST", "/api/annotations", { time: -1, text: "" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { message: string }).message).toContain("time must be");
    expect((await send("POST", "/api/annotations", "{", "application/json")).status).toBe(400);
    // An event record has the id 0: it takes no change.
    expect((await send("PUT", "/api/annotations/0", { time: 1, text: "x" })).status).toBe(404);
    expect((await send("GET", "/api/chart-events?name=a*b")).status).toBe(400);
  });

  it("takes the login of a note from the request hook, and refuses a write that the hook refuses", async () => {
    const added = await send("POST", "/api/annotations", { time: NOW - 5 * MINUTE, text: "by ana", login: "mallory" });
    expect(added.status).toBe(200);
    const { id } = (await added.json()) as { id: number };
    const read = async (): Promise<GrafanaAnnotation | undefined> =>
      ((await (await send("GET", `/api/annotations?from=${String(NOW - HOUR)}&to=${String(NOW)}`, undefined, undefined, null)).json()) as GrafanaAnnotation[]).find((a) => a.id === id);
    expect(await read()).toMatchObject({ login: "ana" });
    // A change keeps the author of the note.
    expect((await send("PATCH", `/api/annotations/${String(id)}`, { text: "changed", login: "mallory" })).status).toBe(200);
    expect(await read()).toMatchObject({ login: "ana", text: "changed" });
    const anonymous = await send("POST", "/api/annotations", { time: NOW, text: "x" }, "application/json", null);
    expect(anonymous.status).toBe(403);
    expect((await send("DELETE", `/api/annotations/${String(id)}`, undefined, undefined, "bob")).status).toBe(403);
    expect((await send("PATCH", `/api/annotations/${String(id)}`, { text: "y" }, "application/json", "bob")).status).toBe(403);
    expect((await send("POST", "/api/annotations", { time: NOW, text: "by bob" }, "application/json", "bob")).status).toBe(200);
    expect((await send("DELETE", `/api/annotations/${String(id)}`)).status).toBe(200);
  });
});

describe("a sink with no request hook of the notes", () => {
  it("reads the events, and refuses each write of a note", async () => {
    const { life, port } = await startSink({ profile: localDev, path: ":memory:", now: () => NOW });
    try {
      const base = `http://127.0.0.1:${String(port)}`;
      const added = await fetch(`${base}/api/annotations`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ time: NOW, text: "x" }) });
      expect(added.status).toBe(403);
      expect((await fetch(`${base}/api/annotations/1`, { method: "DELETE" })).status).toBe(403);
      expect((await fetch(`${base}/api/annotations?from=${String(NOW - HOUR)}&to=${String(NOW)}`)).status).toBe(200);
    } finally {
      await life.shutdown("the test ended");
    }
  });
});
