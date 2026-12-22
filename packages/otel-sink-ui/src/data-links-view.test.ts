// @vitest-environment happy-dom
/**
 * The UI test of the links: the page links in the header, the panel links of a view, and the data links in the details
 * of a log record. An internal link opens another view of the page with the same time range.
 */
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { LinkOptions } from "./data-links.ts";
import type { ViewLink } from "./link.ts";
import type { SinkQuery } from "./model.ts";
import { mount, type MountOptions } from "./mount.tsx";
import { sampleQuery, sampleSpans } from "./sample.ts";

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const HOUR = 3_600_000;
const TRACE = "5eed00005eed00005eed00005eed0000";
const SPAN = "00000000abc00001";

/** The parameters of each query of the views */
const asked: Record<string, unknown>[] = [];

/** One log record of the service `api`, with a trace and the attribute `pr` */
const query: SinkQuery = async (route, params) =>
  asked.push({ route, ...params }) > 0 && route === "logs"
    ? [{ timeMs: NOW - 1000, service: "api", severity: 17, body: "deploy failed", traceId: TRACE, spanId: SPAN, attributes: { pr: 42 }, resource: { "service.name": "api" } }]
    : [];

const LINKS: LinkOptions = {
  page: [{ title: "Board ${env}", url: "https://grafana.test/d/abc", keepTime: true }],
  panels: [{ title: "Runbook of ${tab}", panel: "logs", url: "https://runbook.test/${tab}" }],
  data: [
    { title: "PR ${__value.raw}", fields: ["pr"], url: "https://github.com/o/r/pull/${__value.raw}", newTab: true },
    { title: "Logs of the trace", fields: ["trace_id"], explore: { tab: "logs", logql: '{trace_id="${__value.raw}"}' } },
  ],
};

/** This function lets React and the fixture answer finish their work */
const settle = async (ms = 20): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

beforeAll(() => {
  // happy-dom has no canvas and loads no icons: the views measure text and fetch the SVG of each icon.
  globalThis.fetch = (async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { "content-type": "image/svg+xml" } })) as typeof fetch;
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({ font: "", measureText: (text: string) => ({ width: text.length * 7 }) });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let unmount = (): void => {};
afterEach(() => {
  act(() => unmount());
  document.body.replaceChildren();
});

/** The views of the fixture with the links, and the last view that the page gave as a link */
const mounted = async (options: Partial<MountOptions> = {}): Promise<{ root: HTMLElement; last: () => ViewLink | undefined }> => {
  const element = document.createElement("div");
  document.body.append(element);
  let last: ViewLink | undefined;
  await act(async () => {
    unmount = mount(element, { query, now: () => NOW, links: LINKS, variables: { env: "prod" }, onLink: (link) => (last = link), ...options });
  });
  await settle(200);
  return { root: element, last: () => last };
};

const anchors = (root: ParentNode, selector: string): HTMLAnchorElement[] => [...root.querySelectorAll<HTMLAnchorElement>(`${selector} a`)];
const page = (root: HTMLElement): HTMLElement => root.querySelector<HTMLElement>("[data-otel-sink-ui]")!;

/** This function opens the details of the first record. */
const openDetails = async (root: HTMLElement): Promise<HTMLElement> => {
  const body = root.querySelector<HTMLElement>('ol[aria-label="Log records"] button[aria-expanded]');
  expect(body, "the body of the record").not.toBeNull();
  await act(async () => body?.click());
  await settle();
  return root.querySelector<HTMLElement>('[data-testid="log-details"]')!;
};

const click = async (anchor: HTMLAnchorElement | undefined): Promise<void> => {
  expect(anchor, "the link").toBeDefined();
  await act(async () => anchor?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
  await settle(200);
};

describe("the links of the views", { timeout: 15_000 }, () => {
  it("shows the page links with the variables and the time range, and the panel links of the open view", async () => {
    const { root } = await mounted();
    const [board] = anchors(root, 'nav[aria-label="Links of the page"]');
    expect(board?.textContent).toBe("Board prod");
    expect(board?.getAttribute("href")).toBe(`https://grafana.test/d/abc?from=${NOW - HOUR}&to=${NOW}`);
    expect(anchors(root, 'nav[aria-label="Links of the logs view"]').map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["Runbook of logs", "https://runbook.test/logs"]]);
  });

  it("shows the data links of each value in the details of a record", async () => {
    const { root } = await mounted();
    const details = await openDetails(root);
    const [pr] = anchors(details, '[data-value-links="pr"]');
    expect([pr?.textContent, pr?.getAttribute("href"), pr?.getAttribute("target"), pr?.getAttribute("rel")]).toEqual(["PR 42", "https://github.com/o/r/pull/42", "_blank", "noopener noreferrer"]);
    expect(anchors(details, '[data-value-links="service"]').map((a) => a.textContent)).toEqual(["Traces of api", "Logs of api"]);
    expect(anchors(details, '[data-value-links="service.name"]').map((a) => a.textContent)).toEqual(["Traces of api", "Logs of api"]);
    expect(anchors(details, '[data-value-links="trace_id"]').map((a) => a.textContent)).toEqual(["Logs of the trace"]);
    // A value with no data link has no row of links.
    expect(details.querySelector('[data-value-links="span_id"]')).toBeNull();
  });

  it("opens the traces of a service in the page, with the same preset range", async () => {
    const { root, last } = await mounted({ range: "6h" });
    const details = await openDetails(root);
    const traces = anchors(details, '[data-value-links="service"]').find((a) => a.textContent === "Traces of api");
    expect(traces?.getAttribute("href")).toBe("?tab=traces&service=api&range=6h");
    await click(traces);
    expect([page(root).dataset["tab"], page(root).dataset["service"], page(root).dataset["range"]]).toEqual(["traces", "api", "6h"]);
    expect(last()).toMatchObject({ tab: "traces", service: "api", range: "6h" });
    // The panel links of the logs view go with it.
    expect(root.querySelector('nav[aria-label="Links of the logs view"]')).toBeNull();
  });

  it("opens the LogQL query of a link with the same absolute range", async () => {
    const from = NOW - 2 * HOUR;
    const to = NOW - 30_000;
    const { root, last } = await mounted({ from, to });
    asked.length = 0;
    const details = await openDetails(root);
    await click(anchors(details, '[data-value-links="trace_id"]')[0]);
    expect(page(root).dataset["range"]).toBe("absolute");
    expect(last()).toMatchObject({ tab: "logs", from, to, logql: `{trace_id="${TRACE}"}` });
    expect(last()?.service).toBeUndefined();
    // The logs view runs the query of the link in the range of the page.
    expect(asked.filter((p) => p["route"] === "logql")).toContainEqual({ route: "logql", query: `{trace_id="${TRACE}"}`, since: from, until: to, limit: 500, pages: "true" });
  });

  it("shows no page links and no panel links with no links, and the default links of a service", async () => {
    const { root } = await mounted({ links: undefined });
    expect(root.querySelector("nav")).toBeNull();
    const details = await openDetails(root);
    expect(anchors(details, "[data-value-links]").map((a) => a.textContent)).toEqual(["Traces of api", "Logs of api", "Traces of api", "Logs of api"]);
    act(() => unmount());
    const none = await mounted({ links: { defaults: false } });
    expect((await openDetails(none.root)).querySelector("[data-value-links]")).toBeNull();
  });

  it("shows the data links of the fields of a span, with the row of the span", async () => {
    const root = sampleSpans(NOW, 0)[0]!;
    const links: LinkOptions = {
      data: [{ title: "Status ${__value.raw} of ${__data.fields.name}", fields: ["http.response.status_code"], url: "https://status.test/${__value.raw}?trace=${__data.fields.trace_id}" }],
    };
    const view = await mounted({ query: sampleQuery(NOW), links, tab: "traces", trace: root.traceId, span: root.spanId });
    for (let i = 0; i < 20 && view.root.querySelector('[data-testid="span-details"]') === null; i++) await settle(50);
    const details = view.root.querySelector<HTMLElement>('[data-testid="span-details"]')!;
    expect(details, "the details of the span").not.toBeNull();
    const [status] = anchors(details, '[data-value-links="http.response.status_code"]');
    const code = String(root.attributes["http.response.status_code"]);
    expect([status?.textContent, status?.getAttribute("href")]).toEqual([`Status ${code} of ${root.name}`, `https://status.test/${code}?trace=${root.traceId}`]);
    expect(anchors(details, '[data-value-links="service"]').map((a) => a.textContent)).toEqual([`Traces of ${root.service}`, `Logs of ${root.service}`]);
  });
});
