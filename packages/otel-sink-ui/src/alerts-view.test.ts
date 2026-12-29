// @vitest-environment happy-dom
/**
 * The UI test of the alerts tab: the alert engine of the sink evaluates a rule over a store, and the tab shows the
 * firing rule, its instance, the silence, the contact point and the state history from the events of the store.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./app.tsx";
import type { SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import { alertEngine, type AlertEngine } from "../../otel-sink/src/alerting.ts";
import { eventWindowOf } from "../../otel-sink/src/api.ts";
import { events } from "../../otel-sink/src/query.ts";
import { addSilence } from "../../otel-sink/src/silences.ts";
import { openStore, type Store } from "../../otel-sink/src/store.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no canvas. Grafana measures text on a canvas, so the test gives it a context that measures each character as 7 px.
HTMLCanvasElement.prototype.getContext = function getContext() {
  return new Proxy({ measureText: (value: string) => ({ width: value.length * 7 }) }, { get: (target, key) => (key in target ? target[key as "measureText"] : () => undefined) });
} as unknown as HTMLCanvasElement["getContext"];

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const MIN = 60_000;

let root: Root | undefined;
const stores: Store[] = [];
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  for (const store of stores.splice(0)) store.close();
});

/** A store with a gauge `queue_depth` of the services `api` (deep) and `billing` (calm), and an engine after two ticks */
const engineOf = async (): Promise<{ store: Store; engine: AlertEngine }> => {
  const store = openStore(":memory:");
  stores.push(store);
  const point = (service: string, atMs: number, value: number) => ({ timeNs: BigInt(atMs) * 1_000_000n, service, metric: "queue_depth", attributes: "{}", value, histogram: null });
  store.insert({ points: [point("api", NOW - 3 * MIN, 40), point("api", NOW - MIN, 50), point("billing", NOW - MIN, 2)] });
  const engine = alertEngine(
    {
      rules: [
        {
          id: "queue-deep",
          title: "The queue is deep",
          query: { language: "promql", text: "queue_depth", rangeMs: MIN, stepMs: MIN },
          condition: { op: ">", threshold: 10 },
          pendingMs: MIN,
          labels: { team: "core" },
          severity: "severe",
        },
      ],
      contactPoints: [{ name: "phone", kind: "ntfy" }],
      policy: { contactPoint: "phone" },
      silences: [{ id: "deploy", matchers: [{ label: "service", op: "=", value: "api" }], startsMs: NOW - 10 * MIN, endsMs: NOW + 10 * MIN, comment: "the deploy of api" }],
    },
    () => store,
  );
  addSilence(store.db, { matchers: [{ label: "service", op: "=", value: "search" }], startsMs: NOW, endsMs: NOW + 20 * MIN }, "ana", NOW);
  await engine.tick(NOW - 2 * MIN);
  await engine.tick(NOW - MIN / 2);
  return { store, engine };
};

/** The query of the page: the routes `alerts` and `events` from the engine and the store, through JSON as on the wire */
const queryOf = (store: Store, engine: AlertEngine): SinkQuery => async (route: SinkRoute, params: SinkParams) => {
  const url = `/api/${route}?${new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)])).toString()}`;
  if (route === "alerts") return JSON.parse(JSON.stringify(engine.view(NOW)));
  if (route === "events") return JSON.parse(JSON.stringify(events(store.db, eventWindowOf(url, NOW))));
  return [];
};

const until = async <T>(find: () => T | null | undefined): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`the element did not come. The page text is "${document.body.textContent ?? ""}".`);
};

const text = (testId: string): string => document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "";

describe("the alerts tab", () => {
  it("shows the firing rule with its silenced instance, the silence, the contact point and the state history", async () => {
    const { store, engine } = await engineOf();
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    // The zone of the page is UTC+05:30, so the end of the silence (12:10 UTC) shows as 17:40.
    act(() => root?.render(createElement(App, { query: queryOf(store, engine), now: () => NOW, tab: "alerts", range: "1h", zone: "Asia/Kolkata" })));
    const rule = await until(() => document.querySelector<HTMLElement>('[data-rule="queue-deep"]'));
    expect(rule.dataset["state"]).toBe("alerting");
    expect(text("alerts-summary")).toContain("1 firing");
    expect(text("alerts-summary")).toContain("1 silenced");
    const rows = [...rule.querySelectorAll<HTMLElement>("tr[data-instance]")].map((row) => [row.dataset["state"], row.textContent]);
    expect(rows).toEqual([
      ["alerting", expect.stringContaining('service="api", team="core"')],
      ["normal", expect.stringContaining('service="billing", team="core"')],
    ]);
    expect(rows[0]?.[1]).toContain("silenced");
    expect(rule.textContent).toContain("When last > 10 for 1 min");
    expect(text("alerts-silences")).toContain('service="api"');
    expect(text("alerts-silences")).toContain("the deploy of api");
    // A silence of the store shows the person who added it.
    expect(text("alerts-silences")).toContain("until 2026-12-21 17:50 by ana");
    expect(text("alerts-silences")).toContain("until 2026-12-21 17:40");
    expect(text("alerts-contact-points")).toBe("Contact points: phone (ntfy)");
    const history = [...document.querySelectorAll<HTMLElement>('[data-testid="alerts-history"] [data-change]')].map((row) => row.dataset["change"]);
    expect(history).toEqual(["alerting", "pending"]);
  });

  it("shows an empty state when the sink has no rule", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const empty: SinkQuery = async (route) => (route === "alerts" ? { rules: [], silences: [], contactPoints: [], policy: null } : []);
    act(() => root?.render(createElement(App, { query: empty, now: () => NOW, tab: "alerts", range: "1h" })));
    await until(() => document.querySelector('[data-view="alerts"]'));
    expect(document.body.textContent).toContain("No alert rules");
    expect(text("alerts-history")).toContain("No change of a state in the time range.");
  });

  it("shows a rule with a hidden instance as unknown, and the count of the rules that it cannot read", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const instances = [{ instance: "a", state: "normal", sinceMs: NOW }, { instance: "b", state: "burning", sinceMs: NOW }];
    const odd: SinkQuery = async (route) => (route === "alerts" ? { rules: [{ rule: { id: "odd" }, evaluatedMs: NOW, instances }, { rule: {} }] } : { rows: [] });
    act(() => root?.render(createElement(App, { query: odd, now: () => NOW, tab: "alerts", range: "1h" })));
    const rule = await until(() => document.querySelector<HTMLElement>('[data-rule="odd"]'));
    expect(rule.dataset["state"]).toBe("unknown");
    expect(rule.textContent).toContain("The view cannot read 1 instance");
    expect(text("alerts-summary")).toContain("1 unknown");
    expect(text("alerts-summary")).toContain("1 not readable");
    expect(text("alerts-history")).toContain("The answer of the sink is not a list of events.");
  });

  it("shows a problem, and not an empty list, for an answer with no list of rules", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(createElement(App, { query: async () => ({}), now: () => NOW, tab: "alerts", range: "1h" })));
    await until(() => document.body.textContent?.includes("The answer of the sink has no list of alert rules."));
    expect(document.body.textContent).not.toContain("No alert rules");
  });
});
