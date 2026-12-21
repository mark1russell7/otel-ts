// @vitest-environment happy-dom
/**
 * The UI test of the query inspector: after a query of the logs view, a reader opens the inspector. It shows the route,
 * the params, the time of the answer, the count of rows and the raw JSON.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./app.tsx";
import { INSPECTOR_JSON_SHOWN } from "./inspector.ts";
import type { SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no canvas. Grafana measures text on a canvas, so the test gives it a context that measures each character as 7 px.
HTMLCanvasElement.prototype.getContext = function getContext() {
  return new Proxy({ measureText: (value: string) => ({ width: value.length * 7 }) }, { get: (target, key) => (key in target ? target[key as "measureText"] : () => undefined) });
} as unknown as HTMLCanvasElement["getContext"];

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const until = async <T>(find: () => T | null | undefined | false): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`the element did not come. The page is: ${document.body.textContent?.slice(0, 600)}`);
};

const element = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const text = (testId: string): string => element(`[data-testid="${testId}"]`)?.textContent ?? "";
const button = (label: string): HTMLElement | undefined => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (target: HTMLElement): Promise<void> => {
  await act(async () => target.click());
};
/** The value of one key in a list of keys and values */
const valueOf = (list: string, key: string): string | undefined => {
  const term = [...document.querySelectorAll(`dl[aria-label="${list}"] dt`)].find((dt) => dt.textContent === key);
  return term?.nextElementSibling?.textContent ?? undefined;
};
const pick = (route: string): HTMLElement | null => element(`[data-testid="inspector"] button[data-route="${route}"]`);

const mount = (query: SinkQuery): void => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(createElement(App, { query, now: () => NOW, tab: "logs", range: "1h" })));
};

describe("the query inspector", () => {
  it("shows the route, the params, the time, the rows and the raw JSON of a query", async () => {
    const sample = sampleQuery(NOW);
    const answers = new Map<SinkRoute, unknown>();
    mount(async (route: SinkRoute, params: SinkParams) => {
      const answer = await sample(route, params);
      answers.set(route, answer);
      return answer;
    });
    await until(() => text("log-count").endsWith("records"));
    expect(element('[data-testid="inspector"]')).toBeNull();
    await click(await until(() => button("Inspector")));
    // The default is the newest query of a view, not the services query of the frame.
    await until(() => valueOf("Query", "Route") === "logs/page");
    expect(valueOf("Params", "since")).toBe(String(NOW - 3_600_000));
    expect(valueOf("Params", "until")).toBe(String(NOW));
    expect(valueOf("Params", "limit")).toBe("1000");
    expect(valueOf("Query", "Took")).toMatch(/^[\d.]+ (µs|ms|s)$/);
    expect(valueOf("Query", "Answered at")).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
    const answer = answers.get("logs/page") as { readonly logs: readonly unknown[] };
    expect(answer.logs.length).toBeGreaterThan(0);
    expect(valueOf("Query", "Rows")).toBe(String(answer.logs.length));
    // A long answer shows its start, with a note. The sample has more records than the panel shows.
    const full = JSON.stringify(answer, null, 2);
    expect(full.length).toBeGreaterThan(INSPECTOR_JSON_SHOWN);
    expect(text("inspector-json")).toBe(full.slice(0, INSPECTOR_JSON_SHOWN));
    expect(text("inspector")).toContain("The first 100,000 of");
    // A short answer shows whole.
    const services = await until(() => pick("services"));
    await click(services);
    await until(() => valueOf("Query", "Route") === "services");
    expect(JSON.parse(text("inspector-json"))).toEqual(JSON.parse(JSON.stringify(answers.get("services"))));
  });

  it("keeps the picked query while newer answers come, and follows the newest again on request", async () => {
    mount(sampleQuery(NOW));
    await until(() => text("log-count").endsWith("records"));
    await click(await until(() => button("Inspector")));
    await click(await until(() => pick("services")));
    await until(() => valueOf("Query", "Route") === "services");
    await click(await until(() => button("Reload")));
    await until(() => document.querySelectorAll('[data-testid="inspector"] button[data-route="logs/page"]').length === 2);
    expect(valueOf("Query", "Route")).toBe("services");
    await click(await until(() => button("Follow the newest")));
    await until(() => valueOf("Query", "Route") === "logs/page");
    await click(await until(() => button("Inspector")));
    expect(element('[data-testid="inspector"]')).toBeNull();
  });

  it("shows the problem and the body of a refused query", async () => {
    const sample = sampleQuery(NOW);
    const refusal = { problems: ["severity must be a number"] };
    mount(async (route: SinkRoute, params: SinkParams) => {
      if (route === "logs/page" || route === "logs") throw refusal;
      return sample(route, params);
    });
    await until(() => (element('[data-view="logs"]')?.textContent ?? "").includes("severity must be a number"));
    await click(await until(() => button("Inspector")));
    await until(() => valueOf("Query", "Problem") === "severity must be a number");
    expect(valueOf("Query", "Rows")).toBe("none");
    expect(JSON.parse(text("inspector-json"))).toEqual(refusal);
  });
});
