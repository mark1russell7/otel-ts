/**
 * The tests of the signal `labels` of the query of names: the attribute keys of the log records and the events, and the
 * values of one key, each with its count. A label browser of a page reads them and writes a LogQL stream selector.
 */
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanKind, trace } from "@opentelemetry/api";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterEach, describe, expect, it } from "vitest";
import { nameWindowOf } from "./api.ts";
import { logRows, type LogsExport } from "./otlp.ts";
import { labelsQuery, names, nameWindowProblems, SERVICE_LABEL, type NameView } from "./query.ts";
import { openStore, type Store } from "./store.ts";

const T0 = 1_700_000_000_000;
const ALL = { sinceMs: 0, limit: 50, signal: "labels" } as const;

const nanos = (ms: number): string => String(BigInt(ms) * 1_000_000n);

type Value = { readonly stringValue: string } | { readonly intValue: string } | { readonly boolValue: boolean } | Record<string, never>;

/** A log record of the fixture: its service, its time, its attributes and its event name */
interface Spec {
  readonly service: string;
  readonly timeMs: number;
  readonly attributes: Readonly<Record<string, Value>>;
  readonly eventName?: string;
}

/** This function gives an export with one resource for each record, so each record has its own service. */
const exportOf = (specs: readonly Spec[]): LogsExport => ({
  resourceLogs: specs.map((spec) => ({
    resource: { attributes: [{ key: "service.name", value: { stringValue: spec.service } }] },
    scopeLogs: [
      {
        logRecords: [
          {
            timeUnixNano: nanos(spec.timeMs),
            severityNumber: 9,
            body: { stringValue: "a record" },
            attributes: Object.entries(spec.attributes).map(([key, value]) => ({ key, value })),
            ...(spec.eventName === undefined ? {} : { eventName: spec.eventName }),
          },
        ],
      },
    ],
  })),
});

/** Five records in two services. One record is an event, so it goes to the table of the events. */
const SPECS: readonly Spec[] = [
  { service: "checkout", timeMs: T0, attributes: { "http.route": { stringValue: "/cart" }, retry: { boolValue: true } } },
  { service: "checkout", timeMs: T0 + 1, attributes: { "http.route": { stringValue: "/cart" }, attempt: { intValue: "3" } } },
  { service: "inventory", timeMs: T0 + 2, attributes: { "http.route": { stringValue: "/stock" }, empty: {} } },
  { service: "inventory", timeMs: T0 + 3, attributes: {} },
  { service: "inventory", timeMs: T0 + 4, attributes: { "deploy.id": { stringValue: "d-7" } }, eventName: "deploy.done" },
];

const stops: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

/** This function opens a store in memory with the records of the fixture, and closes it after the test. */
function seeded(): Store {
  const store = openStore(":memory:");
  stops.push(() => store.close());
  store.insert({ logs: logRows(exportOf(SPECS)) });
  return store;
}

/** The name, the count, the newest time and the services of each row, in one short form */
const rowsOf = (views: readonly NameView[]): (readonly [string, number, number, string])[] =>
  views.map((view) => [view.name, view.count, view.lastMs - T0, view.services.join(",")] as const);

describe("the attribute keys of the log records", () => {
  it("gives each key of the window with its count, its newest time and its services, in the order of the keys", () => {
    const store = seeded();
    expect(rowsOf(names(store.db, ALL))).toEqual([
      ["attempt", 1, 1, "checkout"],
      ["deploy.id", 1, 4, "inventory"],
      ["empty", 1, 2, "inventory"],
      ["http.route", 3, 2, "checkout,inventory"],
      ["retry", 1, 0, "checkout"],
    ]);
  });

  it("keeps to the window, the service and the limit", () => {
    const store = seeded();
    expect(names(store.db, { ...ALL, sinceMs: T0 + 1 }).map((view) => view.name)).toEqual(["attempt", "deploy.id", "empty", "http.route"]);
    expect(names(store.db, { ...ALL, untilMs: T0 + 1 }).map((view) => view.name)).toEqual(["http.route", "retry"]);
    expect(names(store.db, { ...ALL, service: "inventory" }).map((view) => view.name)).toEqual(["deploy.id", "empty", "http.route"]);
    expect(names(store.db, { ...ALL, limit: 2 }).map((view) => view.name)).toEqual(["attempt", "deploy.id"]);
  });
});

describe("the values of one key", () => {
  it("gives each value of the key as the text that a LogQL matcher compares, with its count", () => {
    const store = seeded();
    expect(rowsOf(names(store.db, { ...ALL, label: "http.route" }))).toEqual([
      ["/cart", 2, 1, "checkout"],
      ["/stock", 1, 2, "inventory"],
    ]);
    expect(rowsOf(names(store.db, { ...ALL, label: "retry" }))).toEqual([["true", 1, 0, "checkout"]]);
    expect(rowsOf(names(store.db, { ...ALL, label: "attempt" }))).toEqual([["3", 1, 1, "checkout"]]);
  });

  it("gives no value for an attribute with no value, and none for a key that no record has", () => {
    const store = seeded();
    expect(names(store.db, { ...ALL, label: "empty" })).toEqual([]);
    expect(names(store.db, { ...ALL, label: "missing" })).toEqual([]);
  });

  it("gives the services of the records for the label service, also of a record with no attribute", () => {
    const store = seeded();
    expect(rowsOf(names(store.db, { ...ALL, label: SERVICE_LABEL }))).toEqual([
      ["checkout", 2, 1, "checkout"],
      ["inventory", 3, 4, "inventory"],
    ]);
    expect(rowsOf(names(store.db, { ...ALL, label: SERVICE_LABEL, sinceMs: T0 + 2, service: "checkout" }))).toEqual([]);
  });

  it("sends the key as a parameter, never as a part of the statement", () => {
    const query = labelsQuery({ ...ALL, label: `x' OR 1=1 --` });
    expect(query.sql).not.toContain("OR 1=1");
    expect(query.params).toContain(`x' OR 1=1 --`);
  });
});

describe("the query string of the labels", () => {
  it("reads the label, and refuses a label of another signal, an empty label and a long label", () => {
    expect(nameWindowOf("/api/names?of=labels&label=http.route", 0)).toMatchObject({ signal: "labels", label: "http.route" });
    expect(nameWindowOf("/api/names?of=labels", 0).label).toBeUndefined();
    expect(nameWindowProblems(nameWindowOf("/api/names?of=labels&since=0", 0))).toEqual([]);
    expect(nameWindowProblems(nameWindowOf("/api/names?of=labels&label=service&since=0", 0))).toEqual([]);
    expect(nameWindowProblems(nameWindowOf("/api/names?of=spans&label=x&since=0", 0))).toEqual(["label needs of=labels"]);
    expect(nameWindowProblems(nameWindowOf("/api/names?of=labels&label=&since=0", 0))).toEqual(["label must have 1 to 200 characters"]);
    expect(nameWindowProblems(nameWindowOf(`/api/names?of=labels&label=${"k".repeat(201)}&since=0`, 0))).toEqual(["label must have 1 to 200 characters"]);
  });
});

describe("the telemetry of a query of labels", () => {
  it("gives the statement of the query a CLIENT span of SQLite under the span of the request", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const otel = startNodeContext({ serviceName: "otel-sink", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
    stops.push(() => otel.shutdown());
    const store = seeded();

    const found = trace.getTracer("test").startActiveSpan("request", (span) => {
      try {
        return names(store.db, { ...ALL, label: "http.route" });
      } finally {
        span.end();
      }
    });

    expect(found).toHaveLength(2);
    const spans = await capture.spans();
    const request = spans.find((span) => span.name === "request");
    const selects = spans.filter((span) => span.attributes["db.system.name"] === "sqlite" && span.attributes["db.operation.name"] === "SELECT");
    expect(selects).toHaveLength(1);
    expect(selects[0]?.kind).toBe(SpanKind.CLIENT);
    expect(selects[0]?.attributes["db.namespace"]).toBe("otel-sink");
    expect(selects[0]?.parentSpanContext?.spanId).toBe(request?.spanContext().spanId);
  });
});
