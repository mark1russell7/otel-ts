// @vitest-environment happy-dom
/**
 * The tests of the stitched trace: the decoder, the model of the rows, the sample data, and the view that expands a
 * stub in place.
 */
import { seedOf } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import fc from "fast-check";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import { mount } from "./mount.tsx";
import { sampleQuery, sampleSpans } from "./sample.ts";
import { callerOf, callSpans, readStitched, spanKey, stitchedWaterfall, toggled, type JunctionState, type Stitched } from "./stitch.ts";
import { SINK_TOO_OLD } from "./too-old.ts";
import { readTrace, waterfall, type SpanRow } from "./traces.ts";
import { stubLayout } from "../test/dom-stubs.ts";

const NOW = Date.UTC(2026, 11, 22, 12);
const SEED = seedOf("otel-sink-ui/stitch");
const id = (n: number, digits: number): string => n.toString(16).padStart(digits, "0");
/** The sample request that starts a receipt job, and the trace of that job */
const SPANS = sampleSpans(NOW, 4);
const TRACE = SPANS[0]!.traceId;
const RECEIPT = SPANS.flatMap((s) => s.links)[0]!.traceId;

const span = (trace: number, n: number, parent: number | null, startMs: number, durationMs = 10): SpanRow => ({
  traceId: id(trace, 32),
  spanId: id(n, 16),
  parentId: parent === null ? null : id(parent, 16),
  service: `s${trace}`,
  name: `span ${n}`,
  kind: 1,
  startMs,
  durationMs,
  status: 0,
  attributes: {},
  statusMessage: null,
  resource: null,
  scope: null,
  events: [],
  links: [],
});

describe("the model of a stitched trace", () => {
  /** A forest: trace 0 is open, and trace `i` continues a span of an earlier trace. Each trace has 1 to 4 spans in a chain. The span ids repeat between the traces. */
  const forest = fc
    .array(fc.record({ caller: fc.nat(), at: fc.nat(), spans: fc.integer({ min: 1, max: 4 }), start: fc.integer({ min: 0, max: 500 }), state: fc.constantFrom<JunctionState>("open", "open", "open", "closed", "missing", "cut") }), { maxLength: 10 })
    .map((nodes): Stitched => {
      const all = [{ caller: 0, at: 0, spans: 3, start: 100, state: "open" as JunctionState }, ...nodes];
      return {
        truncated: false,
        traces: all.map((node, i) => ({ traceId: id(i + 1, 32), depth: 0, logs: [], spans: Array.from({ length: node.spans }, (_, n) => span(i + 1, n + 1, n === 0 ? null : n, 1000 + node.start + n)) })),
        junctions: nodes.map((node, k) => {
          const caller = node.caller % (k + 1);
          return { from: { traceId: id(caller + 1, 32), spanId: id((node.at % all[caller]!.spans) + 1, 16) }, to: { traceId: id(k + 2, 32), spanId: id(1, 16) }, state: node.state };
        }),
      };
    });

  it("shows the open trace alone when no span is expanded, as the waterfall of one trace (property)", () => {
    fc.assert(
      fc.property(forest, (stitched) => {
        const alone = waterfall(stitched.traces[0]!.spans);
        const { rows, startMs, durationMs, traces } = stitchedWaterfall(stitched, new Set());
        expect({ rows: rows.map(({ junctions: _, ...row }) => row), startMs, durationMs, traces }).toEqual({ ...alone, traces: 1 });
      }),
      { seed: SEED },
    );
  });

  it("puts each open trace under its span, one level deeper, one time, on one time axis (property)", () => {
    fc.assert(
      fc.property(forest, (stitched) => {
        const { rows, startMs, durationMs, traces } = stitchedWaterfall(stitched, "all");
        const reached = new Set([stitched.traces[0]!.traceId]);
        for (const j of stitched.junctions) if (j.state === "open" && reached.has(j.from.traceId)) reached.add(j.to.traceId);
        expect(new Set(rows.map((row) => row.span.traceId))).toEqual(reached);
        expect(traces).toBe(reached.size);
        expect(new Set(rows.map((row) => spanKey(row.span))).size).toBe(rows.length);
        for (const j of stitched.junctions) {
          if (j.state !== "open" || !reached.has(j.to.traceId)) continue;
          const stub = rows.findIndex((row) => spanKey(row.span) === spanKey(j.from));
          const root = rows.findIndex((row) => spanKey(row.span) === spanKey(j.to));
          expect(root).toBeGreaterThan(stub);
          expect(rows[root]!.depth).toBe(rows[stub]!.depth + 1);
        }
        expect(startMs).toBe(Math.min(...rows.map((row) => row.span.startMs)));
        expect(durationMs).toBe(Math.max(...rows.map((row) => row.span.startMs + row.span.durationMs)) - startMs);
        for (const row of rows) {
          expect(row.left).toBeGreaterThanOrEqual(0);
          expect(row.left + row.width).toBeLessThanOrEqual(1 + 1e-9);
        }
      }),
      { seed: SEED },
    );
  });

  it("closes one span of the stitched view and keeps the others", () => {
    expect(toggled(new Set(), "a", ["a", "b"])).toEqual(new Set(["a"]));
    expect(toggled("all", "a", ["a", "b"])).toEqual(new Set(["b"]));
    expect(toggled(new Set(["a"]), "a", ["a", "b"])).toEqual(new Set());
  });

  it("shows a junction with no stub in the answer at the first row of its trace", () => {
    const stitched: Stitched = { truncated: false, traces: [1, 2].map((t) => ({ traceId: id(t, 32), depth: t - 1, logs: [], spans: [span(t, 1, null, 0)] })), junctions: [{ from: { traceId: id(1, 32), spanId: id(99, 16) }, to: { traceId: id(2, 32), spanId: id(1, 16) }, state: "open" }] };
    expect(stitchedWaterfall(stitched, "all").rows.map((row) => [row.span.traceId, row.depth, row.junctions.length])).toEqual([[id(1, 32), 0, 1], [id(2, 32), 1, 0]]);
  });

  it("decodes an answer, and skips each part that is not whole", () => {
    expect(readStitched({ traces: [{ depth: 1 }, { traceId: "a", spans: [{}] }], junctions: [{ from: { traceId: "a", spanId: "b" }, to: { traceId: "c", spanId: "d" }, state: "new" }, { state: "open" }], truncated: true })).toEqual({
      traces: [{ traceId: "a", depth: 0, spans: [], logs: [] }],
      junctions: [],
      truncated: true,
    });
    fc.assert(fc.property(fc.anything(), (value) => void expect(readStitched(value).junctions).toEqual([])), { seed: SEED });
  });
});

describe("the junctions of the sample data", () => {
  it("has a request with a receipt job, which reads from the two ends", async () => {
    const query = sampleQuery(NOW);
    const request = readTrace(await query("trace", { id: TRACE }));
    const stub = request.spans.find((s) => s.name === "start receipt")!;
    expect(callSpans(request, TRACE)).toContain(spanKey(stub));
    const stitched = readStitched(await query("trace/stitched", { id: TRACE }));
    expect(stitched.traces.slice(0, 2).map((t) => t.traceId)).toEqual([TRACE, RECEIPT]);
    expect(stitched.junctions[0]).toMatchObject({ from: { spanId: stub.spanId }, to: { traceId: RECEIPT }, state: "open" });
    const receipt = readTrace(await query("trace", { id: RECEIPT }));
    expect(callerOf(receipt.spans)).toEqual({ traceId: TRACE, spanId: stub.spanId });
    // The forward link into the receipt is from its caller: the receipt has no call of its own.
    expect(receipt.linkedBy).toHaveLength(1);
    expect(callSpans(receipt, RECEIPT)).toEqual(new Set());
  });
});

let unmount = (): void => {};
let calls: SinkRoute[] = [];
beforeAll(() => {
  stubLayout(1000);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  act(() => unmount());
  document.body.replaceChildren();
  calls = [];
});

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
};

const opened = async (trace: string, answer: (route: SinkRoute, params: SinkParams, sample: SinkQuery) => Promise<unknown> = (route, params, sample) => sample(route, params)): Promise<HTMLElement> => {
  const element = document.createElement("div");
  document.body.append(element);
  const sample = sampleQuery(NOW);
  await act(async () => {
    unmount = mount(element, {
      tab: "traces",
      trace,
      now: () => NOW,
      query: (route, params) => {
        calls.push(route);
        return answer(route, params, sample);
      },
    });
  });
  await settle();
  return element;
};

const press = async (found: HTMLElement | null | undefined): Promise<void> => {
  expect(found).toBeTruthy();
  await act(async () => found!.click());
  await settle();
};
const button = (root: Element, text: string): HTMLElement | undefined => [...root.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === text);
const names = (root: Element): string[] => [...root.querySelectorAll<HTMLElement>("[data-span]")].map((row) => `${row.dataset["traceId"] === RECEIPT ? "receipt" : "request"} ${row.getAttribute("aria-level")}`);
const choose = (root: Element, label: string): Promise<void> => press([...root.querySelectorAll<HTMLElement>("label")].find((l) => l.textContent === label));

describe("the view of a stitched trace", { timeout: 20_000 }, () => {
  it("expands a stub in place and closes it, and reads the stitched trace at the first expand only", async () => {
    const root = await opened(TRACE);
    const alone = names(root);
    expect(alone.every((row) => row.startsWith("request"))).toBe(true);
    expect(calls).not.toContain("trace/stitched");
    const stub = [...root.querySelectorAll('[data-testid="junction"]')].find((line) => line.closest("[data-span]")!.textContent!.includes("start receipt"))!;
    await press(button(stub, "Show the trace of this call"));
    // StrictMode runs the first load two times in a test.
    const reads = calls.filter((route) => route === "trace/stitched").length;
    const rows = names(root);
    const at = rows.findIndex((row) => row.startsWith("receipt"));
    expect(rows.filter((row) => row.startsWith("receipt"))).toEqual(["receipt 4", "receipt 5", "receipt 5"]);
    expect(rows[at - 1]).toBe("request 3");
    expect(root.querySelector('[data-testid="stitched-summary"]')!.textContent).toContain("2 traces");
    // The details of a span of the expanded trace open in place, with its own ids.
    const child = root.querySelector<HTMLElement>(`[data-trace-id="${RECEIPT}"]`)!;
    await press(child.querySelector("button"));
    expect(root.querySelector('[data-testid="span-details"]')!.textContent).toContain(RECEIPT);
    const again = [...root.querySelectorAll('[data-testid="junction"]')].map((line) => button(line, "Hide the trace of this call")).find(Boolean);
    await press(again);
    expect(names(root)).toEqual(alone);
    await choose(root, "Stitched");
    expect(names(root).filter((row) => row.startsWith("receipt"))).toHaveLength(3);
    await choose(root, "Split");
    expect(names(root)).toEqual(alone);
    expect(calls.filter((route) => route === "trace/stitched")).toHaveLength(reads);
  });

  it("goes from a trace to its caller", async () => {
    const root = await opened(RECEIPT);
    // The receipt has no call of its own, so it has no switch.
    expect([...root.querySelectorAll("label")].map((l) => l.textContent)).not.toContain("Stitched");
    await press(button(root.querySelector('[data-view="trace"]')!, "Caller"));
    expect(names(root)).toContain("request 1");
    expect(root.querySelector('[data-testid="span-details"]')!.textContent).toContain(TRACE);
  });

  it("shows a trace that the reader does not see as a closed call, with no link", async () => {
    const root = await opened(TRACE, async (route, params, sample) => {
      if (route !== "trace/stitched") return sample(route, params);
      const { traces, junctions } = readStitched(await sample(route, params));
      return { traces: traces.slice(0, 1), junctions: junctions.slice(0, 1).map((j) => ({ ...j, state: "closed" })), truncated: false };
    });
    await choose(root, "Stitched");
    const closed = root.querySelector('[data-junction="closed"]')!;
    expect(closed.textContent).toBe("This call continues in a trace that you do not have access to.");
    expect(closed.querySelector("button, a")).toBeNull();
    expect(names(root).some((row) => row.startsWith("receipt"))).toBe(false);
  });

  it("keeps the open trace when the sink is too old or fails, and records the read as a draw", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      const root = await opened(TRACE, async (route, params, sample) => {
        if (route === "trace/stitched") throw Object.assign(new Error("The sink is older than version 9.9.9."), { code: SINK_TOO_OLD });
        return sample(route, params);
      });
      const alone = names(root);
      await choose(root, "Stitched");
      expect(root.querySelector('[data-testid="too-old"]')!.textContent).toContain("9.9.9");
      expect(names(root)).toEqual(alone);
      const draw = (await capture.spans()).filter((s) => s.name === "draw stitched trace");
      expect(draw.map((s) => s.attributes["error.type"])).toContain(SINK_TOO_OLD);
    } finally {
      unregister();
      await capture.shutdown();
    }
  });
});
