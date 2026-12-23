// @vitest-environment happy-dom
/**
 * The UI test of the kinds of profiles: the switch of the view asks the sink for the CPU, the allocations or the heap in
 * use, and the view writes the bytes with their unit. The list of the spans of a function asks for the same kind.
 */
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HEAP_SAMPLE_TYPES, HEAP_SAMPLE_UNIT } from "@mark1russell7/otel-ts/node/profile";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./app.tsx";
import type { ViewLink } from "./link.ts";
import type { SinkParams, SinkQuery } from "./model.ts";
import { CPU_TYPE, PROFILE_KINDS } from "./profiles.ts";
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

/** This function mounts the profiles view on the sample data. It gives the parameters of each query of the route. */
const mount = (of: "flame" | "flame/spans" = "flame", props: Partial<ComponentProps<typeof App>> = { tab: "profiles" }): SinkParams[] => {
  const sample = sampleQuery(NOW);
  const asked: SinkParams[] = [];
  const query: SinkQuery = (route, params) => {
    if (route === of) asked.push(params);
    return sample(route, params);
  };
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(createElement(App, { query, now: () => NOW, ...props })));
  return asked;
};

const text = async (part: string): Promise<void> => {
  for (let i = 0; i < 300; i++) {
    if (document.body.textContent?.includes(part)) return;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`the text "${part}" did not come: ${document.body.textContent}`);
};

const choose = (label: string): void => {
  const input = [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((one) => document.querySelector(`label[for="${one.id}"]`)?.textContent === label);
  if (input === undefined) throw new Error(`no choice ${label}`);
  act(() => input.click());
};

describe("the kinds of profiles", () => {
  it("have the types and the units that the profile collector of otel-ts sends", () => {
    expect(PROFILE_KINDS.map(({ id, type, unit }) => [id, type, unit])).toEqual([
      ["cpu", CPU_TYPE.type, CPU_TYPE.unit],
      ["alloc", HEAP_SAMPLE_TYPES.alloc, HEAP_SAMPLE_UNIT],
      ["inuse", HEAP_SAMPLE_TYPES.inuse, HEAP_SAMPLE_UNIT],
    ]);
  });

  it("start with the CPU, and the switch asks for the chosen kind", async () => {
    const asked = mount();
    await text("of cpu");
    expect(asked.at(-1)).toMatchObject({ type: "cpu", unit: "nanoseconds" });
    choose("Allocations");
    await text("of alloc_space");
    expect(asked.at(-1)).toMatchObject({ type: "alloc_space", unit: "bytes" });
    expect(document.body.textContent).toMatch(/6 profiles · \d+(\.\d+)? MiB of alloc_space/);
    expect(document.querySelector('[role="tree"] [role="treeitem"]')?.getAttribute("title")).toMatch(/total: [\d.]+ MiB \(100 %\)/);
    choose("Heap in use");
    // The sample has no such profile: the view tells how a service sends it.
    await text('heap: { kind: "inuse" }');
    expect(asked.at(-1)).toMatchObject({ type: "inuse_space", unit: "bytes" });
  });

  it("come from the link, and the link gets the chosen kind", async () => {
    const links: ViewLink[] = [];
    const asked = mount("flame", { profile: "alloc", onLink: (link) => links.push(link) });
    await text("of alloc_space");
    expect(asked.every((params) => params["type"] === "alloc_space")).toBe(true);
    choose("CPU");
    await text("of cpu");
    expect(links.at(-1)?.tab).toBe("profiles");
    expect(links.at(-1)?.profile).toBeUndefined();
    choose("Heap in use");
    await text('heap: { kind: "inuse" }');
    expect(links.at(-1)).toMatchObject({ tab: "profiles", profile: "inuse" });
  });

  it("give the spans of a function from the profiles of the chosen kind", async () => {
    const asked = mount("flame/spans");
    choose("Allocations");
    await text("of alloc_space");
    const box = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) => item.textContent === "rankOffers");
    act(() => box?.click());
    await text("Precision: a window of 10 s");
    expect(asked.at(-1)).toMatchObject({ name: "rankOffers", type: "alloc_space", unit: "bytes" });
  });
});
