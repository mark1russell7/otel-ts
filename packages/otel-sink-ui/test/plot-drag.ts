/**
 * The drag over a chart in a DOM test. happy-dom has no layout, so `stubPlotBox` gives the plot area of uPlot its box.
 * The code of uPlot and of the zoom plugin of Grafana runs as in a browser.
 */
import { act } from "react";

/** The place of the plot area of uPlot on the page. Its width and height are the ones that uPlot sets on it. */
const PLOT = { left: 100, top: 40 };

/** This function gives the width in pixels that uPlot gives its plot area. */
export const plotWidth = (over: Element): number => Number.parseFloat((over as HTMLElement).style.width);

/** This function gives the plot area its box, and it gives the function that removes the stub. The other elements keep the empty box of happy-dom. */
export const stubPlotBox = (): (() => void) => {
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    if (this.classList.contains("u-over")) {
      const width = plotWidth(this);
      const height = Number.parseFloat((this as HTMLElement).style.height) || 100;
      const box = { left: PLOT.left, top: PLOT.top, width, height, x: PLOT.left, y: PLOT.top, right: PLOT.left + width, bottom: PLOT.top + height };
      return { ...box, toJSON: () => box } as DOMRect;
    }
    return rect.call(this);
  };
  return () => {
    Element.prototype.getBoundingClientRect = rect;
  };
};

// uPlot ignores a move with no movement while a button is down, so each move has a movement of one pixel.
const mouse = (type: string, x: number, target: EventTarget): void => {
  const init = { bubbles: true, cancelable: true, button: 0, buttons: type === "mouseup" ? 0 : 1, clientX: x, clientY: PLOT.top + 50, movementX: 1, movementY: 1 };
  target.dispatchEvent(new MouseEvent(type, init));
};

/** This function drags over the plot area from the part `f0` to the part `f1` of its width, from its left side. */
export const drag = async (over: Element, f0: number, f1: number): Promise<void> => {
  const width = plotWidth(over);
  const [x0, x1] = [f0 * width, f1 * width];
  await act(async () => {
    mouse("mouseenter", PLOT.left + x0, over);
    mouse("mousemove", PLOT.left + x0, over);
    mouse("mousedown", PLOT.left + x0, over);
    mouse("mousemove", PLOT.left + (x0 + x1) / 2, over);
    mouse("mousemove", PLOT.left + x1, over);
    mouse("mouseup", PLOT.left + x1, document);
  });
};
