import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sampleQuery, sampleSpans } from "../src/sample.ts";
import { readTraceql, TRACEQL_EXAMPLES } from "../src/traceql.ts";
import type { SpanRow } from "../src/traces.ts";
import { spanRows, type TracesExport } from "../../otel-sink/src/otlp.ts";
import { openStore, type Store } from "../../otel-sink/src/store.ts";
import { traceql, TraceqlError } from "../../otel-sink/src/traceql.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const WINDOW = { since: NOW - 3_600_000, until: NOW, limit: 100, spans: 3 };
const SERVICES = ["checkout", "inventory", "gateway"];

const attributesOf = (record: Readonly<Record<string, unknown>>) =>
  Object.entries(record).map(([key, value]) => ({ key, value: typeof value === "number" ? { intValue: String(value) } : { stringValue: String(value) } }));

const nanos = (ms: number): string => String(BigInt(Math.round(ms * 1e6)));

/** The sample spans as an OTLP export: one resource for each span */
const exportOf = (spans: readonly SpanRow[]): TracesExport => ({
  resourceSpans: spans.map((s) => ({
    resource: { attributes: attributesOf({ ...s.resource, "service.name": s.service }) },
    scopeSpans: [
      {
        spans: [
          {
            traceId: s.traceId,
            spanId: s.spanId,
            ...(s.parentId === null ? {} : { parentSpanId: s.parentId }),
            name: s.name,
            kind: s.kind ?? 0,
            startTimeUnixNano: nanos(s.startMs),
            endTimeUnixNano: nanos(s.startMs + s.durationMs),
            attributes: attributesOf(s.attributes),
            status: { code: s.status, ...(s.statusMessage === null ? {} : { message: s.statusMessage }) },
          },
        ],
      },
    ],
  })),
});

/** The queries that the sink and the sample must answer alike: the examples of the box, and each part of the subset */
const QUERIES = [
  ...TRACEQL_EXAMPLES.map((e) => e.query),
  "{ }",
  '{ name = "stock.read" && status != error }',
  '{ name =~ "GET .*" } | select(name, status, kind, span.http.response.status_code, .missing)',
  '{ name !~ "GET .*" && kind = client }',
  "{ span.http.response.status_code >= 500 }",
  "{ .http.response.status_code != 200 }",
  '{ resource.deployment.environment.name = "demo" && duration < 5ms }',
  '{ name = "cart.load" } > { status = error } > { }',
  '{ statusMessage = "upstream answered 503" }',
];

describe("the sample route traceql against the sink, on the same spans", () => {
  let store: Store;
  beforeAll(() => {
    store = openStore(":memory:");
    store.insert({ spans: spanRows(exportOf(Array.from({ length: 200 }, (_, k) => sampleSpans(NOW, k)).flat())) });
  });
  afterAll(() => store.close());

  /** The parts of an answer that the view shows, with no times: the store keeps whole milliseconds of a start. */
  const shown = (answer: unknown) =>
    readTraceql(answer)?.traces.map((t) => [t.traceId, t.service, t.name, t.spans, t.failed, t.services, t.matched, t.partial, t.spanSet.map((s) => [s.spanId, s.service, s.name, s.status, s.selected])]);

  for (const hidden of [[], ["inventory"], ["gateway"]]) {
    it.each(QUERIES)(`gives the same traces for %s, with ${hidden.length === 0 ? "no hidden service" : `${hidden[0]} hidden`}`, async (query) => {
      const params = { ...WINDOW, query, ...(hidden.length === 0 ? {} : { hidden: hidden.join(",") }) };
      const sink = traceql(store.db, { sinceMs: WINDOW.since, untilMs: WINDOW.until, limit: WINDOW.limit, spans: WINDOW.spans, query, hidden });
      const sample = await sampleQuery(NOW)("traceql", params);
      expect(shown(sample)).toEqual(shown(JSON.parse(JSON.stringify(sink))));
      for (const service of hidden) expect(SERVICES.filter((s) => JSON.stringify(shown(sink)).includes(`"${s}"`))).not.toContain(service);
    });
  }

  it("has examples that give traces on a sink", () => {
    for (const { query } of TRACEQL_EXAMPLES) expect(traceql(store.db, { sinceMs: WINDOW.since, limit: 10, query }).traces.length, query).toBeGreaterThan(0);
  });

  it("refuses the query of the screenshot gate at the same position", async () => {
    const query = '{ resource.service.name = "gateway" } >> { status = error }';
    expect(() => traceql(store.db, { sinceMs: 0, limit: 10, query })).toThrow(TraceqlError);
    let position: number | undefined;
    try {
      traceql(store.db, { sinceMs: 0, limit: 10, query });
    } catch (error) {
      position = (error as TraceqlError).position;
    }
    await expect(sampleQuery(NOW)("traceql", { ...WINDOW, query })).rejects.toMatchObject({ position });
  });
});
