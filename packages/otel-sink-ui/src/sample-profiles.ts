/**
 * The sample flame graph of the demo: the CPU time of a small Node.js service, in the shape of the answer of the route
 * `flame`. The demo has no sink, so it gives one fixed graph for each time range.
 */
import type { SinkParams } from "./model.ts";
import type { FlameNode } from "./profiles.ts";

const MS = 1_000_000;

/** This function makes a node whose total is its self value plus the totals of its children. */
const node = (name: string, file: string, selfMs: number, children: readonly FlameNode[] = []): FlameNode => {
  const self = selfMs * MS;
  return { name, file, self, total: children.reduce((sum, child) => sum + child.total, self), children: [...children].sort((a, b) => b.total - a.total) };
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

/** This function gives the answer of the route `flame` in the demo: the sample graph for the CPU, else an empty graph. */
export const sampleFlame = (params: SinkParams): unknown => {
  const cpu = (params["type"] ?? "cpu") === "cpu" && (params["unit"] ?? "nanoseconds") === "nanoseconds";
  return {
    sampleType: params["type"] ?? "cpu",
    sampleUnit: params["unit"] ?? "nanoseconds",
    profiles: cpu ? 6 : 0,
    root: cpu ? ROOT : node("(all)", "", 0),
  };
};
