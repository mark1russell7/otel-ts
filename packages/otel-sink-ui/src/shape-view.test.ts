// @vitest-environment happy-dom
/** The UI test of the view Shape: it lists each retired service of the record of a sink store. */
import { createTheme } from "@grafana/data";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { ShapeView } from "./shape-view.tsx";
import { shapeRecord } from "../../otel-sink/src/shape-check.ts";
import { retireShapeService } from "../../otel-sink/src/shape-retire.ts";
import { openStore } from "../../otel-sink/src/store.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

/** The text of the list of the retired services of a view over the record of `services`, or null with no list */
const listOf = async (services: readonly string[]): Promise<string[] | null> => {
  const store = openStore(":memory:");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    for (const service of services) retireShapeService(store.db, { service, reason: "shut down" }, NOW);
    const record = JSON.parse(JSON.stringify(shapeRecord(store.db))) as unknown;
    const query = async (): Promise<unknown> => record;
    await act(async () => root.render(createElement(ShapeView, { query, theme: createTheme(), reload: 0, now: () => NOW, narrow: true })));
    for (let i = 0; i < 100 && container.querySelector('[data-view="trace-shape"]') === null; i++) await act(() => new Promise((ok) => setTimeout(ok, 10)));
    expect(container.querySelector('[data-view="trace-shape"]')).not.toBeNull();
    const list = container.querySelector('[data-testid="shape-retired"]');
    return list === null ? null : [...list.querySelectorAll("li")].map((item) => item.textContent ?? "");
  } finally {
    act(() => root.unmount());
    container.remove();
    store.close();
  }
};

describe("the view Shape", () => {
  it("lists each retired service with its date and reason, and has no list with no retire", async () => {
    expect(await listOf(["web", "mailer"])).toEqual(["mailer · retired 2026-12-05 · shut down", "web · retired 2026-12-05 · shut down"]);
    expect(await listOf([])).toBeNull();
  });
});
