/**
 * The sample profiles of the demo: the CPU time and the allocations of a small Node.js service, in the shape of the
 * answer of the route `flame`. The demo has no sink, so it gives fixed graphs for each time range.
 */
import type { SinkParams } from "./model.ts";
import type { FlameNode } from "./profiles.ts";
import type { SpanRow } from "./traces.ts";

const MS = 1_000_000;

/** This function makes a node whose total is its self value plus the totals of its children. */
const node = (name: string, file: string, selfMs: number, children: readonly FlameNode[] = []): FlameNode => {
  const self = selfMs * MS;
  return { name, file, self, total: children.reduce((sum, child) => sum + child.total, self), children: [...children].sort((a, b) => b.total - a.total) };
};

/** This function gives the first function of the graph with the name, or undefined when the graph has none. */
const find = (node: FlameNode, name: string): FlameNode | undefined => {
  if (node.name === name) return node;
  for (const child of node.children) {
    const found = find(child, name);
    if (found !== undefined) return found;
  }
  return undefined;
};

const ROOT = node("(all)", "", 0, [
  node("processTimers", "node:internal/timers", 2, [
    node("listOnTimeout", "node:internal/timers", 1, [
      node("refreshPrices", "src/prices.ts", 4, [
        node("fetchOffers", "src/offers.ts", 3, [node("parse", "undici/lib/web/fetch/body.js", 18), node("onData", "undici/lib/dispatcher/client-h1.js", 9)]),
        node("rankOffers", "src/rank.ts", 22, [node("compare", "src/rank.ts", 14)]),
      ]),
    ]),
  ]),
  node("processTicksAndRejections", "node:internal/process/task_queues", 3, [
    node("handleRequest", "src/server.ts", 2, [
      node("readCatalog", "src/catalog.ts", 5, [node("all", "@mark1russell7/sqlite/dist/index.js", 31), node("JSON.parse", "", 12)]),
      node("render", "src/render.ts", 16, [node("escapeHtml", "@mark1russell7/text/dist/index.js", 6)]),
    ]),
  ]),
  node("(garbage collector)", "", 11),
  node("(idle)", "", 40),
]);

/** The samples of one span of the sample service: the path to the function that handles a request, and what it starts */
const SPAN_SAMPLES = node("(all)", "", 0, ROOT.children.filter((child) => find(child, "handleRequest") !== undefined));

/** The allocations of the sample service: the functions of the program, with no idle time and no garbage collector */
const ALLOCATIONS = node("(all)", "", 0, ROOT.children.filter((child) => !child.name.startsWith("(")));

/** This function gives the sample graph of the type and the unit of a query, or undefined when the demo has no such profile. */
const graphOf = (params: SinkParams): FlameNode | undefined => {
  const kind = `${params["type"] ?? "cpu"} ${params["unit"] ?? "nanoseconds"}`;
  if (params["span"] !== undefined) return kind === "cpu nanoseconds" ? SPAN_SAMPLES : undefined;
  return kind === "cpu nanoseconds" ? ROOT : kind === "alloc_space bytes" ? ALLOCATIONS : undefined;
};

/** This function gives the answer of the route `flame` in the demo: a sample graph for the CPU or the allocations, else an empty graph. */
export const sampleFlame = (params: SinkParams): unknown => {
  const graph = graphOf(params);
  return {
    sampleType: params["type"] ?? "cpu",
    sampleUnit: params["unit"] ?? "nanoseconds",
    profiles: graph === undefined ? 0 : params["span"] === undefined ? 6 : 1,
    root: graph ?? node("(all)", "", 0),
  };
};

/** The length of a sample profile, in milliseconds: the length of a capture of the profile collector of otel-ts */
const PROFILE_MS = 10_000;

/**
 * This function gives the answer of the route `flame/spans` in the demo: the spans of the range and the service that
 * overlap one of the 6 newest sample profiles, one in each minute. With the parameter `span`, the list has only that
 * span, with the exact time of the function in it.
 */
export const sampleFlameSpans = (params: SinkParams, spans: readonly SpanRow[]): unknown => {
  const until = Number(params["until"]);
  const graph = graphOf(params);
  const target = graph === undefined ? undefined : find(graph, String(params["name"]));
  const found = target !== undefined;
  if (params["span"] !== undefined) {
    const exact = found ? spans.filter((span) => span.spanId === params["span"]).map((span) => ({ ...span, overlapMs: span.durationMs, total: target.total })) : [];
    return { name: params["name"], file: params["file"] ?? null, profiles: exact.length, read: exact.length, precision: "exact", linked: exact.length, windowMs: found ? PROFILE_MS : 0, spans: exact };
  }
  const starts = found ? Array.from({ length: 6 }, (_, i) => until - (i + 1) * 60_000) : [];
  const rows = spans
    .filter((span) => params["service"] === undefined || span.service === params["service"])
    .map((span) => ({
      ...span,
      overlapMs: starts.reduce((sum, from) => sum + Math.max(0, Math.min(span.startMs + span.durationMs, from + PROFILE_MS) - Math.max(span.startMs, from)), 0),
    }))
    .filter((span) => span.overlapMs > 0)
    .sort((a, b) => b.overlapMs - a.overlapMs || b.startMs - a.startMs)
    .slice(0, Number(params["limit"] ?? 100));
  return { name: params["name"], file: params["file"] ?? null, profiles: starts.length, read: starts.length, precision: "window", linked: 0, windowMs: found ? PROFILE_MS : 0, spans: rows };
};
