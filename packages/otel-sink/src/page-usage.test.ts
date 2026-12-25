import { localDev } from "@mark1russell7/service";
import { PAGE_USAGE_EVENTS, toOtlpUsageLogs, type PageUsageRecord } from "@mark1russell7/otel-ts/page-usage";
import { describe, expect, it } from "vitest";
import type { LogView } from "./query.ts";
import { startSink } from "../test/sink.test-util.ts";

const NOW = Date.UTC(2026, 11, 2, 9);
const HOUR = 3_600_000;

/** Two views of the orders and one of the map, with one record of each other kind */
const records = (): PageUsageRecord[] => {
  const orders = { viewId: "v1", route: "/orders/", role: "guest" } as const;
  return [
    { ...orders, event: PAGE_USAGE_EVENTS.view, timeMs: NOW - 9000, navigation: "navigate" },
    { ...orders, event: PAGE_USAGE_EVENTS.action, timeMs: NOW - 8000, action: "order.open" },
    { ...orders, event: PAGE_USAGE_EVENTS.vital, timeMs: NOW - 7000, navigation: "navigate", vital: { name: "lcp", value: 912.5, delta: 912.5, rating: "good" } },
    { ...orders, event: PAGE_USAGE_EVENTS.error, timeMs: NOW - 6000, errorType: "TypeError" },
    { ...orders, event: PAGE_USAGE_EVENTS.time, timeMs: NOW - 5000, visibleMs: 4000 },
    { ...orders, viewId: "v2", event: PAGE_USAGE_EVENTS.view, timeMs: NOW - 4000, navigation: "reload" },
    { ...orders, viewId: "v3", route: "/map/", event: PAGE_USAGE_EVENTS.view, timeMs: NOW - 3000, navigation: "navigate" },
  ];
};

describe("the records of @mark1russell7/otel-ts/page-usage in the sink", () => {
  it("answer which pages people open, for how long, and what they use, with the queries of the README", async () => {
    const { life, port } = await startSink({ profile: localDev, path: ":memory:", now: () => NOW });
    const get = async (path: string): Promise<unknown> => (await fetch(`http://127.0.0.1:${port}${path}`)).json();
    try {
      const body = JSON.stringify(toOtlpUsageLogs(records(), { "service.name": "shop" }));
      const sent = await fetch(`http://127.0.0.1:${port}/v1/logs`, { method: "POST", headers: { "content-type": "application/json" }, body });
      expect(sent.status).toBe(200);

      const events = (await get("/api/events?name=otel_ts.usage.*")) as LogView[];
      expect(events.map((event) => [event.eventName, event.attributes["url.template"]])).toEqual([
        ["otel_ts.usage.view", "/map/"],
        ["otel_ts.usage.view", "/orders/"],
        ["otel_ts.usage.view_time", "/orders/"],
        ["otel_ts.usage.error", "/orders/"],
        ["otel_ts.usage.action", "/orders/"],
        ["otel_ts.usage.view", "/orders/"],
      ]);
      expect(events[2]?.attributes).toMatchObject({ "otel_ts.usage.view.visible_ms": 4000, "otel_ts.usage.viewer.role": "guest" });
      expect((await get("/api/events?name=browser.web_vital")) as LogView[]).toMatchObject([{ attributes: { "browser.web_vital.name": "lcp", "browser.web_vital.value": 912.5 } }]);
      // The records of the health of a page keep their own prefix
      expect(await get("/api/events?name=otel_ts.page.*")).toEqual([]);

      const query = encodeURIComponent('sum by (url_template) (count_over_time({service="shop"} |= "otel_ts.usage.view " [1h]))');
      const views = (await get(`/api/logql?query=${query}&since=${NOW - HOUR}&until=${NOW}&step=${HOUR}`)) as { series: { labels: Record<string, string>; points: { value: number }[] }[] };
      expect(Object.fromEntries(views.series.map(({ labels, points }) => [labels["url_template"], points.at(-1)?.value]))).toEqual({ "/map/": 1, "/orders/": 2 });
    } finally {
      await life.shutdown("the test ended");
    }
    expect(life.errors).toEqual([]);
  });
});
