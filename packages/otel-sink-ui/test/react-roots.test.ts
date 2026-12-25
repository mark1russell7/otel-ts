// @vitest-environment happy-dom
/** The test of the setup of the UI tests: it sees each open React root, and no icon goes to the network. */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { openRoots, withoutIcons } from "./react-roots.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("counts each root until its unmount, also when a second root takes its place", async () => {
  expect(openRoots()).toBe(0);
  const first = createRoot(document.createElement("div"));
  const second = createRoot(document.createElement("div"));
  await act(async () => first.render(createElement("p", null, "one")));
  await act(async () => second.render(createElement("p", null, "two")));
  expect(openRoots()).toBe(2);
  await act(async () => second.unmount());
  expect(openRoots()).toBe(1);
  await act(async () => first.unmount());
  expect(openRoots()).toBe(0);
});

it("answers the fetch of an icon with 404, and sends each other fetch on", async () => {
  const real = vi.fn(async () => new Response("the sink"));
  const fetchOf = withoutIcons(real);
  expect((await fetchOf("/public/build/img/icons/unicons/download-alt.svg")).status).toBe(404);
  expect((await fetchOf(new Request("http://localhost:3000/a.svg?x=1"))).status).toBe(404);
  expect(real).not.toHaveBeenCalled();
  expect(await (await fetchOf("http://127.0.0.1:1/api/logs?format=svg")).text()).toBe("the sink");
});
