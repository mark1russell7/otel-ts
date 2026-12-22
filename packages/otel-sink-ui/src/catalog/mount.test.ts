// @vitest-environment happy-dom
/**
 * The UI test of the mounts: the span and the metrics of each render, the log records of a wrong prop, a wrong row and
 * a failed query, the event `pick`, the color scheme, and the start from new props.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanPages, stubCanvas, until } from "../../test/happy-dom.ts";
import { sampleQuery } from "../sample.ts";
import type { SinkQuery } from "../model.ts";
import { mountSinkAlerts, mountSinkLogs, mountSinkMetrics, mountSinkProfiles, mountSinkTraces, type SinkMounted } from "./mount.tsx";
import { SINK_EMIT_MESSAGE, SINK_FAULT_MESSAGE, SINK_PROP_MESSAGE, SINK_QUERY_MESSAGE, SINK_RENDER_METRICS, SINK_RENDER_SPAN, SINK_ROWS_MESSAGE, type SinkAttributes } from "./telemetry.ts";

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const query = sampleQuery(NOW);
const MOUNTS = { logs: mountSinkLogs, traces: mountSinkTraces, metrics: mountSinkMetrics, profiles: mountSinkProfiles } as const;

beforeAll(stubCanvas);
cleanPages();

interface Recorded {
  readonly spans: { name: string; attributes: SinkAttributes; ended: boolean; status?: { code: number; message?: string }; exceptions: unknown[]; extra: SinkAttributes[] }[];
  readonly counts: { name: string; value: number; attributes: SinkAttributes | undefined }[];
  readonly records: { name: string; value: number; attributes: SinkAttributes | undefined }[];
  readonly warnings: { message: string; attributes: Readonly<Record<string, string>> }[];
}

/** A tracer, a meter and a logger that keep what they get. */
const recorder = (): Recorded & { readonly telemetry: NonNullable<Parameters<typeof mountSinkLogs>[1]["telemetry"]>; readonly logger: { warn: (message: string, attributes: Readonly<Record<string, string>>) => void } } => {
  const spans: Recorded["spans"] = [];
  const counts: Recorded["counts"] = [];
  const records: Recorded["records"] = [];
  const warnings: Recorded["warnings"] = [];
  return {
    spans,
    counts,
    records,
    warnings,
    telemetry: {
      tracer: {
        startSpan: (name, options) => {
          const span = { name, attributes: { ...options?.attributes }, ended: false, exceptions: [] as unknown[], extra: [] as SinkAttributes[] } as Recorded["spans"][number];
          spans.push(span);
          return {
            setAttributes: (attributes) => void span.extra.push(attributes),
            setStatus: (status) => void (span.status = status),
            recordException: (exception) => void span.exceptions.push(exception),
            end: () => void (span.ended = true),
          };
        },
      },
      meter: {
        createCounter: (name) => ({ add: (value, attributes) => void counts.push({ name, value, attributes }) }),
        createHistogram: (name) => ({ record: (value, attributes) => void records.push({ name, value, attributes }) }),
      },
    },
    logger: { warn: (message, attributes) => void warnings.push({ message, attributes }) },
  };
};

const open = (): HTMLElement => {
  const element = document.createElement("div");
  document.body.append(element);
  return element;
};

let mounted: SinkMounted<never> | undefined;
afterEach(() => {
  mounted?.destroy();
  mounted = undefined;
});

describe("the telemetry of a render", () => {
  for (const view of ["logs", "traces", "metrics", "profiles"] as const) {
    it(`has one span and two metric points for each render of the ${view} view`, async () => {
      const seen = recorder();
      const element = open();
      mounted = (MOUNTS[view] as typeof mountSinkLogs)(element, { props: { service: "api" }, emit: () => undefined, theme: "dark", query, now: () => NOW, ...seen });
      expect(seen.spans).toHaveLength(1);
      expect(seen.spans[0]).toMatchObject({ name: SINK_RENDER_SPAN, ended: true, attributes: { "otel_sink_ui.view": view, "otel_sink_ui.render.cause": "create" } });
      expect(seen.spans[0]?.extra).toStrictEqual([{ "otel_sink_ui.render.state": "ready" }]);
      expect(seen.counts).toStrictEqual([{ name: SINK_RENDER_METRICS.renders, value: 1, attributes: { "otel_sink_ui.view": view, "otel_sink_ui.render.cause": "create", "otel_sink_ui.render.state": "ready" } }]);
      expect(seen.records).toHaveLength(1);
      expect(seen.records[0]).toMatchObject({ name: SINK_RENDER_METRICS.duration });
      expect(seen.records[0]?.value).toBeGreaterThanOrEqual(0);
      mounted.update(undefined, { service: "web" } as never);
      expect(seen.spans.map((span) => span.attributes["otel_sink_ui.render.cause"])).toStrictEqual(["create", "update"]);
      expect(seen.spans.every((span) => span.ended)).toBe(true);
      expect(seen.counts).toHaveLength(2);
      expect(seen.records).toHaveLength(2);
      expect(seen.warnings).toStrictEqual([]);
      await until(() => element.querySelector("[data-otel-sink-ui]"), "the view");
    });
  }

  it("marks a render that throws as a fault: a status, an exception, a metric point and a log record, and shows a text", async () => {
    const seen = recorder();
    const element = open();
    const now = (): number => {
      throw new Error("the clock broke");
    };
    mounted = mountSinkLogs(element, { emit: () => undefined, theme: "light", query, now, ...seen });
    expect(seen.spans[0]?.status).toMatchObject({ code: 2, message: "the clock broke" });
    expect(seen.spans[0]?.exceptions).toHaveLength(1);
    expect(seen.spans[0]?.extra).toStrictEqual([{ "otel_sink_ui.render.state": "fault" }]);
    expect(seen.counts[0]?.attributes).toMatchObject({ "otel_sink_ui.render.state": "fault", "error.type": "Error" });
    expect(seen.warnings.find((w) => w.message === SINK_FAULT_MESSAGE)?.attributes).toMatchObject({ "otel_sink_ui.reason": "the clock broke" });
    expect(element.querySelector('[role="alert"]')?.textContent).toBe("The view cannot draw: the clock broke");
  });

  it("does not fail when the telemetry of the host throws", async () => {
    const element = open();
    const broken = {
      tracer: {
        startSpan: () => {
          throw new Error("no tracer");
        },
      },
      meter: {
        createCounter: () => ({
          add: () => {
            throw new Error("no counter");
          },
        }),
        createHistogram: () => ({
          record: () => {
            throw new Error("no histogram");
          },
        }),
      },
    };
    mounted = mountSinkMetrics(element, { emit: () => undefined, theme: "dark", query, now: () => NOW, telemetry: broken, logger: { warn: () => Promise.reject(new Error("no log")) as never } });
    await until(() => element.querySelector("[data-otel-sink-ui]"), "the view");
  });

  it("renders with no telemetry and no logger", async () => {
    const element = open();
    mounted = mountSinkProfiles(element, { emit: () => undefined, theme: "dark", query, now: () => NOW });
    await until(() => element.querySelector('[data-testid="sink-data-text"]'), "the text");
  });
});

describe("log records, not a crash", () => {
  it("logs each prop that the view cannot use, and draws the view with the other props", async () => {
    const seen = recorder();
    const element = open();
    mounted = mountSinkLogs(element, { props: { range: "2h", promql: "up", service: "api" } as never, emit: () => undefined, theme: "dark", query, now: () => NOW, ...seen });
    const props = seen.warnings.filter((w) => w.message === SINK_PROP_MESSAGE).map((w) => w.attributes["otel_sink_ui.prop"]);
    expect(props.sort()).toStrictEqual(["promql", "range"]);
    expect(seen.warnings[0]?.attributes["otel_sink_ui.view"]).toBe("logs");
    await until(() => element.querySelector("[data-otel-sink-ui]"), "the view");
    expect(element.querySelector("[data-otel-sink-ui]")?.getAttribute("data-service")).toBe("api");
    expect(element.querySelector("[data-otel-sink-ui]")?.getAttribute("data-range")).toBe("1h");
  });

  it("logs the rows that it cannot read, and shows the other rows", async () => {
    const seen = recorder();
    const element = open();
    const rows = (await query("logs/page", { since: 0, until: NOW, limit: 3 })) as { logs: unknown[] };
    const answer = { ...rows, logs: [...rows.logs.slice(0, 2), { wrong: true }, "also wrong"], total: 4 };
    const wrong: SinkQuery = async (route, params) => (route === "logs/page" ? answer : query(route, params));
    mounted = mountSinkLogs(element, { emit: () => undefined, theme: "dark", query: wrong, now: () => NOW, ...seen });
    await until(() => seen.warnings.find((w) => w.message === SINK_ROWS_MESSAGE), "the log record");
    expect(seen.warnings.find((w) => w.message === SINK_ROWS_MESSAGE)?.attributes).toMatchObject({ "otel_sink_ui.route": "logs/page", "otel_sink_ui.rows.unreadable": "2", "otel_sink_ui.view": "logs" });
    await until(() => element.querySelector('[data-testid="sink-data-text"]')?.textContent?.includes("2 log records"), "the text of the two rows");
  });

  it("logs a failed query, and the view shows its problem", async () => {
    const seen = recorder();
    const element = open();
    const failing: SinkQuery = async (route, params) => {
      if (route === "flame") throw Object.assign(new Error("the sink is down"), { problems: ["the sink is down"] });
      return query(route, params);
    };
    mounted = mountSinkProfiles(element, { emit: () => undefined, theme: "dark", query: failing, now: () => NOW, ...seen });
    const warning = await until(() => seen.warnings.find((w) => w.message === SINK_QUERY_MESSAGE), "the log record");
    expect(warning.attributes).toMatchObject({ "otel_sink_ui.route": "flame", "otel_sink_ui.view": "profiles" });
    await until(() => element.textContent?.includes("the sink is down"), "the problem in the view");
    expect(element.querySelector('[data-testid="sink-data-text"]')?.textContent).toContain("The query of the route flame failed");
  });
});

describe("the event pick", () => {
  it("gives the time range that a person chose, and gives nothing at the start", async () => {
    const emit = vi.fn();
    const element = open();
    mounted = mountSinkMetrics(element, { emit, theme: "dark", query, now: () => NOW });
    await until(() => element.querySelector("[data-otel-sink-ui]"), "the view");
    expect(emit).not.toHaveBeenCalled();
    const label = await until(() => [...element.querySelectorAll("label")].find((l) => l.textContent === "6h"), "the preset 6h");
    label.click();
    await until(() => emit.mock.calls.length > 0 && true, "the pick");
    expect(emit).toHaveBeenCalledWith("pick", { traceId: null, spanId: null, from: NOW - 6 * 3_600_000, to: NOW });
  });

  it("gives the trace that a person opened, with no time range", async () => {
    const emit = vi.fn();
    const element = open();
    mounted = mountSinkTraces(element, { emit, theme: "dark", query, now: () => NOW });
    const row = await until(() => element.querySelector<HTMLElement>("li[data-trace] button"), "a trace in the list");
    const id = row.closest("li")?.getAttribute("data-trace");
    row.click();
    await until(() => emit.mock.calls.length > 0 && true, "the pick");
    expect(emit).toHaveBeenCalledWith("pick", { traceId: id, spanId: null, from: null, to: null });
    // The view stays on the traces: it has no tab bar, and a pick does not change the view.
    expect(element.querySelector('[role="tab"]')).toBeNull();
  });

  it("logs an event handler of the host that throws, and goes on", async () => {
    const seen = recorder();
    const element = open();
    mounted = mountSinkMetrics(element, {
      emit: () => {
        throw new Error("the host broke");
      },
      theme: "dark",
      query,
      now: () => NOW,
      ...seen,
    });
    (await until(() => [...element.querySelectorAll("label")].find((l) => l.textContent === "6h"), "the preset 6h")).click();
    await until(() => seen.warnings.find((w) => w.message === SINK_EMIT_MESSAGE), "the log record");
    expect(element.querySelector("[data-otel-sink-ui]")?.getAttribute("data-range")).toBe("6h");
  });
});

describe("the alerts view", () => {
  it("draws the rules and their text, and warns about a rule that it cannot read", async () => {
    const seen = recorder();
    const element = open();
    const wrong: SinkQuery = async (route, params) => {
      const answer = await query(route, params);
      return route === "alerts" ? { ...(answer as object), rules: [...(answer as { rules: unknown[] }).rules, { rule: {} }] } : answer;
    };
    mounted = mountSinkAlerts(element, { emit: () => undefined, theme: "dark", query: wrong, now: () => NOW, ...seen });
    await until(() => element.querySelector('[data-rule="checkout-errors"]'), "the firing rule");
    expect(element.querySelector('[data-testid="sink-data-text"]')?.textContent).toContain("3 alert rules");
    expect(seen.warnings).toStrictEqual([{ message: SINK_ROWS_MESSAGE, attributes: { "otel_sink_ui.view": "alerts", "otel_sink_ui.route": "alerts", "otel_sink_ui.rows.unreadable": "1" } }]);
  });
});

describe("the props", () => {
  it("opens the trace of its props, and starts again at new props", async () => {
    const element = open();
    const traces = (await query("traces/page", { since: 0, until: NOW })) as { traces: { traceId: string; name: string }[] };
    const [first, second] = traces.traces;
    mounted = mountSinkTraces(element, { props: { trace: first?.traceId }, emit: () => undefined, theme: "dark", query, now: () => NOW });
    await until(() => element.querySelector('[data-testid="sink-data-text"]')?.textContent?.includes("spans"), "the spans of the first trace");
    const text = (): string => element.querySelector('[data-testid="sink-data-text"]')?.textContent ?? "";
    const spansOfFirst = text();
    mounted.update(undefined, { trace: second?.traceId } as never);
    await until(() => text() !== spansOfFirst && text().includes("spans"), "the spans of the second trace");
    mounted.update(undefined, {} as never);
    await until(() => text().includes("traces"), "the list of traces");
  });

  it("follows the color scheme of the system, and not a theme that the host gave only at the start", async () => {
    const listeners = new Set<() => void>();
    let dark = false;
    const media = {
      get matches() {
        return dark;
      },
      addEventListener: (_type: string, listener: () => void) => void listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => void listeners.delete(listener),
    };
    const original = globalThis.matchMedia;
    globalThis.matchMedia = (() => media) as never;
    try {
      const seen = recorder();
      const element = open();
      mounted = mountSinkLogs(element, { emit: () => undefined, theme: "light", query, now: () => NOW, ...seen });
      expect(element.querySelector("[data-otel-sink-ui]")?.getAttribute("data-mode")).toBe("light");
      expect(listeners.size).toBe(1);
      dark = true;
      for (const listener of listeners) listener();
      expect(element.querySelector("[data-otel-sink-ui]")?.getAttribute("data-mode")).toBe("dark");
      expect(element.querySelector("section")?.style.colorScheme).toBe("dark");
      expect(seen.spans.map((span) => span.attributes["otel_sink_ui.render.cause"])).toStrictEqual(["create", "theme"]);
      mounted.destroy();
      mounted = undefined;
      expect(listeners.size).toBe(0);
    } finally {
      globalThis.matchMedia = original;
    }
  });

  it("has no tab bar and no theme button, and a region with the name of the view", async () => {
    const element = open();
    mounted = mountSinkMetrics(element, { props: { label: "The memory of the API" }, emit: () => undefined, theme: "dark", query, now: () => NOW });
    await until(() => element.querySelector("[data-otel-sink-ui]"), "the view");
    expect(element.querySelector('[role="tab"]')).toBeNull();
    expect(element.querySelector('button[aria-label="Light theme"]')).toBeNull();
    expect(element.querySelector("section")?.getAttribute("aria-label")).toBe("The memory of the API");
    expect(element.querySelector("h1")?.textContent).toBe("The memory of the API");
    expect(element.querySelector("details summary")?.textContent).toBe("The data as text");
  });

  it("starts the logs view in its LogQL mode with the query of its props", async () => {
    const element = open();
    mounted = mountSinkLogs(element, { props: { logql: '{service="checkout"}' }, emit: () => undefined, theme: "dark", query, now: () => NOW });
    const text = await until(() => /^[1-9]\d* log records/.test(element.querySelector('[data-testid="sink-data-text"]')?.textContent?.replace("The data as text", "") ?? "") && element.textContent, "the records of the query");
    expect(text).toContain("Examples:");
  });
});
