// @vitest-environment happy-dom
/**
 * The UI test of the variables of a dashboard. A query variable loads its options through the query function after the
 * variable that it names, the panels read the values with All as each option and the ad hoc filters of the link, a
 * row and a panel repeat for each value, and each change writes the link. happy-dom has no layout, so the test gives
 * the sizes.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DashboardQuery, PanelFailure, QueryCall, VariableFailure } from "./dashboard.ts";
import { DashboardPage } from "./dashboards.tsx";
import type { SinkParams, SinkRoute } from "./model.ts";
import { stubLayout } from "../test/dom-stubs.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

beforeAll(() => stubLayout(1280));
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const until = async <T>(find: () => T | null | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come. The page is: ${document.body.textContent?.slice(0, 400)}`);
};

const render = (props: Parameters<typeof DashboardPage>[0]): (() => void) => {
  const container = document.createElement("div");
  document.body.append(container);
  let root: Root | undefined = createRoot(container);
  act(() => root?.render(createElement(DashboardPage, props)));
  return () => {
    act(() => root?.unmount());
    root = undefined;
    container.remove();
  };
};

/** The services of each env, as the sink gives them */
const SERVICES: Readonly<Record<string, readonly string[]>> = { prod: ["api", "web", "db"], dev: ["api", "web"] };

/** A series answer of the sink with one series for each label set */
const series = (labels: readonly Record<string, string>[]): unknown => ({ kind: "series", stepMs: 60_000, truncated: false, series: labels.map((one) => ({ labels: one, points: [{ timeMs: NOW, value: 1 }] })) });

const DASHBOARD = {
  title: "Services",
  templating: {
    list: [
      { name: "env", type: "custom", query: "prod,dev", current: { value: "prod" } },
      { name: "service", type: "query", label: "Service", query: 'label_values(up{env=~"$env"}, service)', multi: true, includeAll: true, current: { value: ["$__all"] } },
      { name: "route", type: "textbox", query: "/api" },
      { name: "filters", type: "adhoc" },
      { name: "team", type: "constant", query: "core" },
    ],
  },
  panels: [
    { id: "calls", type: "stat", title: "Calls of $service", gridPos: { x: 0, y: 0, w: 12, h: 4 }, query: { lang: "promql", text: 'sum(up{env=~"$env",service=~"$service",route=~"$route",team="$team"})' } },
    { type: "row", id: "r", title: "Env $env", y: 4, repeat: "env" },
    { id: "each", type: "stat", title: "Service $service", gridPos: { x: 0, y: 5, w: 6, h: 4 }, repeat: "service", query: { lang: "promql", text: 'up{service="$service"}' } },
  ],
};

describe("the variables of a dashboard", () => {
  const calls: { route: SinkRoute; params: SinkParams; call: QueryCall }[] = [];
  const searches: string[] = [];
  let remove: (() => void) | undefined;
  const queries = (): string[] => calls.map((one) => String(one.params["query"]));
  const lastQueryOf = (panel: string): string => String([...calls].reverse().find((one) => one.call.panel === panel)?.params["query"]);
  const lastSearch = (): URLSearchParams => new URLSearchParams(searches.at(-1) ?? "");

  beforeAll(() => {
    const query: DashboardQuery = async (route, params, call) => {
      calls.push({ route, params, call });
      const text = String(params["query"]);
      const env = /env=~"([a-z]+)"/.exec(text)?.[1] ?? "prod";
      if (text.startsWith("count by (service)")) return series((SERVICES[env] ?? []).map((service) => ({ service })));
      return series([{}]);
    };
    remove = render({ query, dashboard: DASHBOARD, now: () => NOW, search: "tab=dash&var-env=dev&var-filters=region|%3D|eu", onSearch: (search) => searches.push(search) });
  });
  afterAll(() => remove?.());

  it("loads the options of the chained variable with the value of the link, before the panels", async () => {
    await until(() => document.querySelector('[data-panel="calls"][data-state="done"]'), "the panel calls");
    expect(calls[0]?.call.panel).toBe("$service");
    expect(calls[0]?.params["query"]).toBe('count by (service) (up{env=~"dev"})');
    expect(calls.filter((one) => one.call.panel === "calls")).toHaveLength(1);
  });

  it("puts All as each option, the constant, the text box and the ad hoc filter of the link into the query of a panel", () => {
    expect(lastQueryOf("calls")).toBe('sum(up{env=~"dev",service=~"(api|web)",route=~"/api",team="core",region="eu"})');
    expect(document.querySelector('[data-panel="calls"]')?.textContent).toContain("Calls of All");
  });

  it("writes each value into the link and keeps the other keys, with no constant", () => {
    const link = lastSearch();
    expect(link.get("tab")).toBe("dash");
    expect(link.get("var-env")).toBe("dev");
    expect(link.getAll("var-service")).toEqual(["$__all"]);
    expect(link.get("var-filters")).toBe("region|=|eu");
    expect(link.has("var-team")).toBe(false);
  });

  it("repeats the row for each env and the panel for each service in it", async () => {
    await until(() => document.querySelector('[data-panel="each~dev~web"][data-state="done"]'), "the copy of web");
    expect([...document.querySelectorAll("[data-section]")].map((one) => one.getAttribute("data-section"))).toEqual(["top", "r~dev"]);
    expect([...document.querySelectorAll('[data-panel^="each"]')].map((one) => one.getAttribute("data-panel"))).toEqual(["each~dev~api", "each~dev~web"]);
    expect(document.querySelector('[data-section="r~dev"] button')?.textContent).toContain("Env dev");
    expect(lastQueryOf("each~dev~web")).toBe('up{service="web",region="eu"}');
    expect(document.querySelector('[data-panel="each~dev~web"]')?.textContent).toContain("Service web");
  });

  it("folds a copy of a repeated row, and its panels run no query", async () => {
    const before = calls.length;
    const fold = document.querySelector<HTMLButtonElement>('[data-section="r~dev"] button[aria-expanded="true"]');
    act(() => fold?.click());
    await until(() => document.querySelector('[data-section="r~dev"] button[aria-expanded="false"]'), "the folded copy");
    expect(document.querySelector('[data-panel^="each"]')).toBeNull();
    expect(calls.length).toBe(before);
    act(() => document.querySelector<HTMLButtonElement>('[data-section="r~dev"] button')?.click());
    await until(() => document.querySelector('[data-panel="each~dev~api"]'), "the open copy");
  });

  it("sends a new value of the text box at Enter, into the query and the link", async () => {
    const input = await until(() => document.querySelector<HTMLInputElement>('[data-variable="route"] input'), "the text box");
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setValue?.call(input, "/orders");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await until(() => lastQueryOf("calls").includes('route=~"/orders"'), "the query with the new route");
    expect(lastSearch().get("var-route")).toBe("/orders");
  });

  it("removes an ad hoc filter, and keeps an empty key in the link", async () => {
    const chip = await until(() => document.querySelector<HTMLButtonElement>('[aria-label="Remove the filter region=eu"]'), "the chip of the filter");
    act(() => chip.click());
    await until(() => !lastQueryOf("calls").includes("region"), "the query with no filter");
    expect(lastSearch().getAll("var-filters")).toEqual([""]);
  });

  it("adds an ad hoc filter from the form", async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    const type = (label: string, text: string): void => {
      const input = document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
      act(() => {
        setValue?.call(input, text);
        input?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    type("Filter label", "zone");
    type("Filter value", "b");
    const add = [...document.querySelectorAll<HTMLButtonElement>("button")].find((one) => one.textContent?.includes("Add filter"));
    act(() => add?.click());
    await until(() => lastQueryOf("calls").includes('zone="b"'), "the query with the new filter");
    expect(lastSearch().get("var-filters")).toBe("zone|=|b");
  });

  it("loads the dependent variable again after a pick of env, and the panels read its new options", async () => {
    const input = await until(() => document.querySelector<HTMLInputElement>('[data-variable="env"] input'), "the picker of env");
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      input.focus();
      setValue?.call(input, "prod");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await until(() => queries().includes('count by (service) (up{env=~"prod"})'), "the load of the services of prod");
    // The query variable has no sort, so the options keep the order of the answer.
    await until(() => lastQueryOf("calls").includes('service=~"(api|web|db)"'), "the query with the services of prod");
    expect(lastSearch().get("var-env")).toBe("prod");
    await until(() => document.querySelector('[data-panel="each~prod~db"]'), "the copy of db");
  });
});

describe("a failed load of the options of a variable", () => {
  it("shows the problem in the bar and gives the record with its trace to the page", async () => {
    const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    const failures: (PanelFailure | VariableFailure)[] = [];
    const query: DashboardQuery = async (_route, params) => {
      if (String(params["query"]).startsWith("count by")) throw { problems: ["no such metric"] };
      return series([{}]);
    };
    const remove = render({ query, dashboard: DASHBOARD, traceparent: () => traceparent, onFailure: (failure) => failures.push(failure), now: () => NOW });
    try {
      const shown = await until(() => document.querySelector('[data-testid="variable-failure"]'), "the problem of the load");
      expect(shown.textContent).toContain("no such metric");
      expect(failures).toEqual([expect.objectContaining({ kind: "variable-failure", variable: "service", route: "promql", message: "no such metric", traceId: "0af7651916cd43dd8448eb211c80319c" })]);
      // The panels still draw: All with no option reads each value.
      await until(() => document.querySelector('[data-panel="calls"][data-state="done"]'), "the panel calls");
    } finally {
      remove();
    }
  });
});
