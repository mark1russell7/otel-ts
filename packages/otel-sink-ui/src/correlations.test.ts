import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CORRELATION_WINDOW_MS,
  CORRELATIONS,
  DEFAULT_DERIVED_FIELDS,
  DERIVED_LINK_LIMIT,
  derivedLinks,
  logSignalLink,
  recordTrace,
  seriesLink,
  seriesService,
  spanFlameLink,
  spanLogsLink,
  spanSignalLink,
  traceLogsLink,
  traceLogsQuery,
  windowOf,
  type SpanPlace,
} from "./correlations.ts";
import { linkSearch, readLink } from "./link.ts";
import type { TabId } from "./model.ts";

const T0 = Date.UTC(2026, 11, 21, 12, 0, 0);
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const SPAN: SpanPlace = { traceId: TRACE.toUpperCase(), spanId: "00f067aa0ba902b7", service: "checkout", startMs: T0, durationMs: 250 };

const SIGNALS: readonly TabId[] = ["logs", "traces", "metrics", "profiles"];

describe("the map of the links between the signals", () => {
  it("has each of the 12 directed pairs of the 4 signals, and each pair has a link that works", () => {
    for (const from of SIGNALS) {
      for (const to of SIGNALS) {
        if (from === to) continue;
        const links = CORRELATIONS.filter((c) => c.from === from && c.to === to);
        expect(links.length, `${from} to ${to}`).toBeGreaterThan(0);
        expect(links.some((c) => c.state === "works"), `${from} to ${to} works`).toBe(true);
      }
    }
    expect(CORRELATIONS.every((c) => c.from !== c.to)).toBe(true);
  });

  it("has no missing link, and the exact link between traces and profiles works in the two directions", () => {
    expect(CORRELATIONS.filter((c) => c.state === "missing")).toEqual([]);
    const exact = CORRELATIONS.filter((c) => c.key === "span id on sample").map((c) => `${c.from}>${c.to}`);
    expect(exact.sort()).toEqual(["profiles>traces", "traces>profiles"]);
  });
});

describe("the links of a trace and a span", () => {
  it("opens the logs of a span: its service, its trace id in lower case and its time with the window", () => {
    expect(spanLogsLink(SPAN)).toEqual({
      tab: "logs",
      service: "checkout",
      from: T0 - CORRELATION_WINDOW_MS,
      to: T0 + 250 + CORRELATION_WINDOW_MS,
      logql: `{service="checkout"} | trace_id="${TRACE}"`,
    });
  });

  it("opens the logs of a whole trace in each service", () => {
    const link = traceLogsLink({ traceId: TRACE, startMs: T0, durationMs: 1000 });
    expect(link).toEqual({ tab: "logs", from: T0 - CORRELATION_WINDOW_MS, to: T0 + 1000 + CORRELATION_WINDOW_MS, logql: `{service=~".+"} | trace_id="${TRACE}"` });
    expect(link.service).toBeUndefined();
  });

  it("opens the metrics and the profiles of the service of a span at its time", () => {
    for (const tab of ["metrics", "profiles"] as const) {
      expect(spanSignalLink(SPAN, tab)).toEqual({ tab, service: "checkout", from: T0 - CORRELATION_WINDOW_MS, to: T0 + 250 + CORRELATION_WINDOW_MS });
    }
  });

  it("opens the flame graph of the samples of a span: its span id in lower case, its service and its time", () => {
    expect(spanFlameLink({ ...SPAN, spanId: SPAN.spanId.toUpperCase() })).toEqual({ ...spanSignalLink(SPAN, "profiles"), flameSpan: SPAN.spanId });
  });

  it("quotes a service with a quote in the LogQL query", () => {
    expect(traceLogsQuery(TRACE, 'a "b"')).toBe(`{service="a \\"b\\""} | trace_id="${TRACE}"`);
  });

  it("gives links that the address of the page keeps: a span link goes through the search of a URL with no change", () => {
    const spanArb = fc.record({
      traceId: fc.string({ unit: fc.constantFrom(..."0123456789abcdef"), minLength: 32, maxLength: 32 }),
      spanId: fc.string({ unit: fc.constantFrom(..."0123456789abcdef"), minLength: 16, maxLength: 16 }),
      service: fc.string({ unit: "grapheme", minLength: 1, maxLength: 12 }),
      startMs: fc.integer({ min: 0, max: 4_000_000_000_000 }),
      durationMs: fc.integer({ min: 0, max: 3_600_000 }),
    });
    fc.assert(
      fc.property(spanArb, fc.constantFrom("logs", "metrics", "profiles", "flame"), (span, tab) => {
        const link = tab === "logs" ? spanLogsLink(span) : tab === "flame" ? spanFlameLink(span) : spanSignalLink(span, tab);
        const back = readLink(linkSearch(link));
        expect(back).toStrictEqual(link);
        // The window holds the whole span.
        expect(back.from).toBeLessThanOrEqual(span.startMs);
        expect(back.to).toBeGreaterThanOrEqual(span.startMs + span.durationMs);
      }),
      { seed: seedOf("otel-sink-ui/correlations/span-link-round-trip"), numRuns: 200 },
    );
  });
});

describe("the links of a log record", () => {
  it("opens the metrics and the profiles of its service around its time", () => {
    expect(logSignalLink({ service: "api", timeMs: T0 }, "metrics")).toEqual({ tab: "metrics", service: "api", from: T0 - CORRELATION_WINDOW_MS, to: T0 + CORRELATION_WINDOW_MS });
    expect(logSignalLink({ service: "", timeMs: 10 }, "profiles")).toEqual({ tab: "profiles", from: 0, to: 10 + CORRELATION_WINDOW_MS });
  });

  it("keeps the window in order and in whole milliseconds", () => {
    expect(windowOf(T0 + 10.4, T0 + 0.6, 5)).toEqual({ from: T0 - 5, to: T0 + 16 });
  });
});

describe("the links of a series", () => {
  const points = [
    { timeMs: T0, value: 1 },
    { timeMs: T0 + 600_000, value: 9 },
    { timeMs: T0 + 1_200_000, value: Number.NaN },
    { timeMs: T0 + 1_800_000, value: 9 },
  ];

  it("opens the traces of the service of the series near its first largest value", () => {
    expect(seriesLink({ labels: { service: "api", route: "/" }, points }, 30_000, "", "traces")).toEqual({
      tab: "traces",
      service: "api",
      from: T0 + 600_000 - CORRELATION_WINDOW_MS,
      to: T0 + 600_000 + CORRELATION_WINDOW_MS,
    });
  });

  it("takes the step as the window when it is longer, and the service of the page when the series has none", () => {
    expect(seriesLink({ labels: {}, points }, 300_000, "billing", "logs")).toEqual({ tab: "logs", service: "billing", from: T0 + 300_000, to: T0 + 900_000 });
    expect(seriesLink({ labels: {}, points }, 0, "", "logs")?.service).toBeUndefined();
  });

  it("gives no link for a series with no finite point", () => {
    expect(seriesLink({ labels: { service: "api" }, points: [] }, 0, "", "traces")).toBeUndefined();
    expect(seriesLink({ labels: { service: "api" }, points: [{ timeMs: T0, value: Number.NaN }] }, 0, "", "traces")).toBeUndefined();
  });

  it("reads the service from the labels service, service_name, service.name and job, in this order", () => {
    expect(seriesService({ job: "j", service_name: "s" })).toBe("s");
    expect(seriesService({ job: "j" })).toBe("j");
    expect(seriesService({ service: "", job: "j" })).toBe("j");
    expect(seriesService({}, "page")).toBe("page");
  });
});

describe("the derived fields of a log body", () => {
  it("finds a trace id after trace_id, traceId, trace.id and trace-id with the default fields", () => {
    for (const body of [`done trace_id=${TRACE}`, `{"traceId":"${TRACE.toUpperCase()}"}`, `trace.id: ${TRACE}`, `Trace-ID = '${TRACE}' x`]) {
      expect(derivedLinks(body).map((l) => l.trace), body).toEqual([TRACE]);
    }
    expect(derivedLinks(`request ${TRACE} done`)).toEqual([]);
    expect(derivedLinks(`trace_id=${TRACE}0`)).toEqual([]);
  });

  it("gives an outside link with the value in the escapes of a URL, and no link for an address that is not http or https", () => {
    const fields = [
      { name: "Order", pattern: "order=(\\S+)", url: "https://shop.example/orders/${__value.raw}" },
      { name: "Bad", pattern: "order=(\\S+)", url: "javascript:alert('${__value.raw}')" },
      { name: "Not a URL", pattern: "order=(\\S+)", url: "${__value.raw}" },
    ];
    expect(derivedLinks("order=a/b?c order=a/b?c", fields)).toEqual([{ name: "Order", value: "a/b?c", href: "https://shop.example/orders/a%2Fb%3Fc" }]);
  });

  it("takes the whole match with no group, skips an expression that does not compile, and keeps to the limit", () => {
    expect(derivedLinks("id-7 id-8", [{ name: "Bad", pattern: "(" }, { name: "Id", pattern: "id-\\d", url: "https://x.example/${__value.raw}" }]).map((l) => l.value)).toEqual(["id-7", "id-8"]);
    const many = Array.from({ length: 50 }, (_, i) => `n${i}`).join(" ");
    expect(derivedLinks(many, [{ name: "N", pattern: "n\\d+", url: "https://x.example/${__value.raw}" }])).toHaveLength(DERIVED_LINK_LIMIT);
  });

  it("opens the OTLP trace of a record first, then the trace of its body, and none with no fields", () => {
    const other = "0af7651916cd43dd8448eb211c80319c";
    expect(recordTrace({ traceId: other, body: `trace_id=${TRACE}` })).toBe(other);
    expect(recordTrace({ traceId: null, body: `trace_id=${TRACE}` })).toBe(TRACE);
    expect(recordTrace({ traceId: null, body: `trace_id=${TRACE}` }, [])).toBeUndefined();
    expect(DEFAULT_DERIVED_FIELDS.every((field) => field.trace === true)).toBe(true);
  });
});
