/**
 * The stubs of a DOM test of the views in happy-dom. happy-dom has no layout, no canvas and no icons: the stubs give
 * each element a width, a canvas that measures each character as 7 px and draws nothing, a resize observer that tells
 * the width at once, and a fetch that finds no icon.
 */
import { vi } from "vitest";

/** This function puts the stubs in place, with `width` as the width of each element. */
export const stubLayout = (width: number): void => {
  // Each member of this object is a function that gives the object again.
  const context: unknown = new Proxy(() => context, { get: (_, key) => (key === "measureText" ? (text: string) => ({ width: text.length * 7 }) : key === Symbol.toPrimitive ? () => 0 : context), set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly changed: (entries: unknown[]) => void;
      constructor(changed: (entries: unknown[]) => void) {
        this.changed = changed;
      }
      readonly observe = (target: Element): void => queueMicrotask(() => this.changed([{ target, contentRect: { width, height: 400 } }]));
      readonly unobserve = (): void => {};
      readonly disconnect = (): void => {};
    },
  );
  // The icons of @grafana/ui load by fetch, and the test has no server.
  vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
  vi.stubGlobal(
    "Path2D",
    class {
      readonly moveTo = (): void => {};
      readonly lineTo = (): void => {};
      readonly arc = (): void => {};
      readonly rect = (): void => {};
      readonly closePath = (): void => {};
    },
  );
};

/** The longest delay of a timer of the tooltip of @grafana/ui (`TooltipPlugin2`), in milliseconds */
export const TOOLTIP_TIMER_MS = 100;

/**
 * This function removes the stubs. Call it in an `afterAll` of the file, after the pages are gone.
 *
 * The tooltip of @grafana/ui does not stop its timer when its chart goes. Then React reads `window` at the end of the
 * timer, also after vitest removed happy-dom. So this function first waits until each such timer ended: Node.js ends
 * the timers of one delay in the order of their starts.
 */
export const restoreLayout = async (): Promise<void> => {
  await new Promise((ok) => setTimeout(ok, TOOLTIP_TIMER_MS));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
};
