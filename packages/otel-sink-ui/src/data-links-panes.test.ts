// @vitest-environment happy-dom
/**
 * The UI test of the links in a split view: each pane has its own links, and an internal link opens its view in the
 * pane that has the link. The other pane stays as it is.
 */
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { LinkOptions } from "./data-links.ts";
import type { ViewLink } from "./link.ts";
import type { SinkQuery } from "./model.ts";
import { mount, type MountOptions } from "./mount.tsx";

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const TRACE = "5eed00005eed00005eed00005eed0000";
const SPAN = "00000000abc00001";
const LOGQL = '{service="checkout"}';

/** The parameters of each query of the views */
const asked: Record<string, unknown>[] = [];

/** One log record of the service `api`, with a trace */
const query: SinkQuery = async (route, params) =>
  asked.push({ route, ...params }) > 0 && route === "logs"
    ? [{ timeMs: NOW - 1000, service: "api", severity: 17, body: "deploy failed", traceId: TRACE, spanId: SPAN, attributes: {}, resource: { "service.name": "api" } }]
    : [];

const LINKS: LinkOptions = {
  page: [{ title: "Home of ${tab}", explore: { tab: "metrics", service: "payments" } }],
  panels: [
    { title: "Runbook of ${tab} for ${service}", panel: "logs", url: "https://runbook.test/${tab}" },
    { title: "Board of ${tab}", panel: "metrics", url: "https://board.test/${tab}" },
  ],
  data: [{ title: "Logs of the trace", fields: ["trace_id"], explore: { tab: "logs", logql: '{trace_id="${__value.raw}"}' } }],
};

/** The width of the box of the panes. happy-dom has no layout, so the test gives a width to that box only. */
const WIDE = 1280;

beforeAll(() => {
  // happy-dom has no canvas and loads no icons: the views measure text and fetch the SVG of each icon.
  globalThis.fetch = (async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { "content-type": "image/svg+xml" } })) as typeof fetch;
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({ font: "", measureText: (text: string) => ({ width: text.length * 7 }) });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.querySelector(":scope > section[data-pane]") === null ? 0 : WIDE;
    },
  });
});

let unmount = (): void => {};
afterEach(() => {
  act(() => unmount());
  document.body.replaceChildren();
});

/** This function lets React and the fixture answer finish their work */
const settle = async (ms = 20): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

/** The page with two panes, and the last view that the page gave as a link */
const mounted = async (options: Partial<MountOptions>): Promise<{ root: HTMLElement; last: () => ViewLink | undefined }> => {
  const element = document.createElement("div");
  document.body.append(element);
  let last: ViewLink | undefined;
  await act(async () => {
    unmount = mount(element, { query, now: () => NOW, links: LINKS, onLink: (link) => (last = link), ...options });
  });
  for (let i = 0; i < 20 && element.querySelectorAll("section[data-pane]").length < 2; i++) await settle(50);
  await settle(200);
  return { root: element, last: () => last };
};

const pane = (root: HTMLElement, name: "left" | "right"): HTMLElement => root.querySelector<HTMLElement>(`section[data-pane="${name}"]`)!;
const texts = (root: ParentNode, selector: string): string[] => [...root.querySelectorAll<HTMLAnchorElement>(`${selector} a`)].map((a) => a.textContent ?? "");

/** This function opens the details of the first record of a pane. */
const openDetails = async (within: HTMLElement): Promise<HTMLElement> => {
  const body = within.querySelector<HTMLElement>('ol[aria-label="Log records"] button[aria-expanded]');
  expect(body, "the body of the record").not.toBeNull();
  await act(async () => body?.click());
  await settle();
  return within.querySelector<HTMLElement>('[data-testid="log-details"]')!;
};

const click = async (anchor: HTMLAnchorElement | undefined): Promise<void> => {
  expect(anchor, "the link").toBeDefined();
  await act(async () => anchor?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
  await settle(200);
};

describe("the links of the panes of a split view", { timeout: 15_000 }, () => {
  it("gives each pane the panel links of its own tab and service", async () => {
    const { root } = await mounted({ tab: "logs", service: "api", split: { tab: "metrics", service: "payments" } });
    expect(texts(pane(root, "left"), "nav")).toEqual(["Runbook of logs for api"]);
    expect(texts(pane(root, "right"), "nav")).toEqual(["Board of metrics"]);
  });

  it("opens an internal link of the right pane in the right pane, and keeps the left pane", async () => {
    const { root, last } = await mounted({ tab: "logs", logql: LOGQL, split: { tab: "logs" } });
    const leftView = pane(root, "left").querySelector('[data-view="logs"]');
    asked.length = 0;
    const details = await openDetails(pane(root, "right"));
    const [logs] = [...details.querySelectorAll<HTMLAnchorElement>('[data-value-links="trace_id"] a')];
    await click(logs);
    expect(last()).toMatchObject({ tab: "logs", logql: LOGQL, split: { tab: "logs", logql: `{trace_id="${TRACE}"}` } });
    // The left pane did not load again.
    expect(pane(root, "left").querySelector('[data-view="logs"]')).toBe(leftView);
    // Only the right pane runs a query: the query of the link, and not the query of the left pane.
    expect(new Set(asked.filter((p) => p["route"] === "logql").map((p) => p["query"]))).toEqual(new Set([`{trace_id="${TRACE}"}`]));
  });

  it("opens a page link of the header in the left pane", async () => {
    const { root, last } = await mounted({ tab: "logs", split: { tab: "traces" } });
    const [home] = [...root.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Links of the page"] a')];
    expect(home?.textContent).toBe("Home of logs");
    await click(home);
    expect(last()).toMatchObject({ tab: "metrics", service: "payments", split: { tab: "traces" } });
  });
});
