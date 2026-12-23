import { describe, expect, it } from "vitest";
import {
  flameLayout,
  flameParams,
  flameSpansParams,
  flameSpansText,
  flameValueText,
  frameHue,
  functionAt,
  MAX_FLAME_DEPTH,
  readFlame,
  readFlameSpans,
  shareText,
  type FlameNode,
} from "./profiles.ts";
import { sampleQuery } from "./sample.ts";

const leaf = (name: string, total: number): FlameNode => ({ name, file: "", self: total, total, children: [] });

// A fixed profile: main 100 = work 60 (leaf 40) + idle 30, and main itself 10
const ROOT: FlameNode = {
  name: "(all)",
  file: "",
  self: 0,
  total: 100,
  children: [
    {
      name: "main",
      file: "src/main.ts",
      self: 10,
      total: 100,
      children: [{ name: "work", file: "src/work.ts", self: 20, total: 60, children: [leaf("leaf", 40)] }, leaf("idle", 30)],
    },
  ],
};

/** The rectangles as [name, depth, x, width], with x and width rounded to 3 digits */
const boxes = (root: FlameNode, focus: readonly number[] = [], minWidth?: number) =>
  flameLayout(root, focus, minWidth).map((rect) => [rect.node.name, rect.depth, Number(rect.x.toFixed(3)), Number(rect.width.toFixed(3))]);

describe("the layout of a flame graph", () => {
  it("gives each node a row below its parent, and a width in proportion to its total", () => {
    expect(boxes(ROOT)).toEqual([
      ["(all)", 0, 0, 1],
      ["main", 1, 0, 1],
      ["work", 2, 0, 0.6],
      ["leaf", 3, 0, 0.4],
      ["idle", 2, 0.6, 0.3],
    ]);
    expect(flameLayout(ROOT).map((rect) => rect.path)).toEqual([[], [0], [0, 0], [0, 0, 0], [0, 1]]);
  });

  it("fills the width with the focused node, and its parents fill the rows above it", () => {
    expect(boxes(ROOT, [0, 0])).toEqual([
      ["(all)", 0, 0, 1],
      ["main", 1, 0, 1],
      ["work", 2, 0, 1],
      ["leaf", 3, 0, 0.667],
    ]);
    expect(flameLayout(ROOT, [0, 0]).map((rect) => rect.focus)).toEqual([true, true, true, false]);
    // A path past the end of the tree stops at the deepest node on it
    expect(boxes(ROOT, [0, 7])).toEqual(boxes(ROOT, [0]));
  });

  it("leaves out a node narrower than the least width, with its children", () => {
    expect(boxes(ROOT, [], 0.5).map(([name]) => name)).toEqual(["(all)", "main", "work"]);
  });

  it("gives only the root for an empty graph", () => {
    expect(boxes({ name: "(all)", file: "", self: 0, total: 0, children: [] })).toEqual([["(all)", 0, 0, 1]]);
  });
});

describe("the answer of the route flame", () => {
  it("decodes a graph, and refuses an answer with no root", () => {
    const graph = readFlame({ sampleType: "cpu", sampleUnit: "nanoseconds", profiles: 2, root: ROOT });
    expect(graph?.root).toEqual(ROOT);
    expect([graph?.sampleType, graph?.profiles]).toEqual(["cpu", 2]);
    expect(readFlame({ profiles: 2 })).toBeUndefined();
    expect(readFlame([])).toBeUndefined();
  });

  it("does not read a node deeper than the deepest stack", () => {
    let deep: FlameNode = leaf("bottom", 1);
    for (let i = 0; i < MAX_FLAME_DEPTH + 5; i++) deep = { name: `f${i}`, file: "", self: 0, total: 1, children: [deep] };
    let depth = 0;
    for (let node = readFlame({ root: deep })?.root; node !== undefined; node = node.children[0]) depth += 1;
    expect(depth).toBe(MAX_FLAME_DEPTH + 1);
  });

  it("asks for the CPU values of the range and the service", () => {
    expect(flameParams({ fromMs: 1000.5, toMs: 2000.5 }, "api")).toEqual({ since: 1000, until: 2001, limit: 1, type: "cpu", unit: "nanoseconds", service: "api" });
    expect(flameParams({ fromMs: 0, toMs: 1 })).not.toHaveProperty("service");
  });

  it("the demo answers a graph whose totals add up", async () => {
    const graph = readFlame(await sampleQuery(Date.UTC(2026, 11, 7))("flame", flameParams({ fromMs: 0, toMs: 1 })));
    expect(graph?.profiles).toBe(6);
    const check = (node: FlameNode): boolean => node.total === node.self + node.children.reduce((sum, child) => sum + child.total, 0) && node.children.every(check);
    expect(graph !== undefined && check(graph.root)).toBe(true);
  });
});

describe("the spans of a function", () => {
  it("ask for the function in focus with its file, and for no function at the root", () => {
    const work = functionAt(ROOT, [0, 0]);
    expect(work?.name).toBe("work");
    expect([functionAt(ROOT, []), functionAt(ROOT, [7])]).toEqual([undefined, undefined]);
    expect(functionAt(ROOT, [0, 9])?.name).toBe("main");
    expect(flameSpansParams(work!, { fromMs: 1.5, toMs: 9.5 }, "api")).toEqual({ since: 1, until: 10, limit: 50, type: "cpu", unit: "nanoseconds", service: "api", name: "work", file: "src/work.ts" });
  });

  it("read each span with its overlap, and tell the precision as a window", () => {
    const span = { traceId: "a".repeat(32), spanId: "b".repeat(16), service: "api", name: "GET /", startMs: 5, durationMs: 7, overlapMs: 3 };
    const found = readFlameSpans({ profiles: 120, read: 100, windowMs: 10_000, spans: [span, { name: "no ids" }] });
    expect(found?.spans).toHaveLength(1);
    expect(found?.spans[0]).toMatchObject({ name: "GET /", overlapMs: 3 });
    expect(flameSpansText(found!)).toBe("Precision: a window of 10 s, not the exact spans. The samples have no span id. Each span in the list ran during a profile with this function (the newest 100 of 120 profiles).");
    expect(flameSpansText({ profiles: 1, read: 1, windowMs: 1500, spans: [] })).toContain("a window of 1.5 s, not the exact spans.");
    expect(readFlameSpans({ problems: [] })).toBeUndefined();
  });

  it("tell the exact spans, with the value of the function in each one", () => {
    const span = { traceId: "a".repeat(32), spanId: "b".repeat(16), service: "api", name: "GET /", startMs: 5, durationMs: 7, overlapMs: 3, total: 4_000_000 };
    const found = readFlameSpans({ profiles: 1, read: 1, precision: "exact", linked: 0.804, windowMs: 10_000, spans: [span] });
    expect(found).toMatchObject({ precision: "exact", linked: 0.804, spans: [{ total: 4_000_000 }] });
    expect(flameSpansText(found!)).toBe("Precision: the exact spans, from the span ids of the samples (1 profile). 80 % of the values of this function have a span id.");
    // A sink from before the span ids gives no precision and no total
    const { total: _, ...old } = span;
    expect(readFlameSpans({ profiles: 1, windowMs: 10_000, spans: [old] })).toMatchObject({ precision: "window", linked: 0 });
    expect(readFlameSpans({ profiles: 1, windowMs: 10_000, spans: [{ ...span, total: null }] })?.spans[0]).not.toHaveProperty("total");
  });

  it("the demo answers the spans of its profiles for a function of its graph only", async () => {
    const now = Date.UTC(2026, 11, 7);
    const range = { fromMs: now - 3_600_000, toMs: now };
    const read = async (name: string) => readFlameSpans(await sampleQuery(now)("flame/spans", flameSpansParams({ name, file: "" }, range, "gateway")));
    const found = await read("render");
    expect([found?.profiles, found?.windowMs, found?.spans.every((span) => span.service === "gateway" && span.overlapMs > 0)]).toEqual([6, 10_000, true]);
    expect(found?.spans.length).toBeGreaterThan(0);
    expect(await read("no such function")).toMatchObject({ profiles: 0, spans: [] });
  });
});

describe("the text of the values", () => {
  it("gives a time for the time units, and the value with its unit for the others", () => {
    expect(flameValueText(3_456_000, "nanoseconds")).toBe("3.46 ms");
    expect(flameValueText(250, "microseconds")).toBe("250 µs");
    expect(flameValueText(1500, "milliseconds")).toBe("1.5 s");
    expect(flameValueText(2048, "bytes")).toBe("2048 bytes");
    expect([shareText(1, 8), shareText(1, 0)]).toEqual(["12.5 %", "0 %"]);
  });

  it("gives one warm hue for each name", () => {
    expect(frameHue("work")).toBe(frameHue("work"));
    expect(["a", "work", "(idle)", "x".repeat(500)].every((name) => frameHue(name) >= 0 && frameHue(name) < 50)).toBe(true);
  });
});
