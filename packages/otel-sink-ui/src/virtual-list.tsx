/**
 * A virtual list: an ordered list in a scroll box that renders only the rows near its scroll place (virtual.ts).
 * The logs view shows its records with it, so a range of 50,000 records keeps the browser fast.
 *
 * - The list measures each rendered row after the render, and when its height changes (for example when its details open).
 *   A row that the list did not render yet has the height estimate.
 * - The list keeps the heights by the key object of each row. A new page at the end keeps the heights of the rows before it.
 *   A change of `layout` (for example the width or the display options) drops the heights.
 * - Near the end of the rows, the list calls `onNearEnd`, so the view loads the next page.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { FALLBACK_VIEWPORT, nearEnd, ROW_ESTIMATE, rowOffsets, virtualWindow } from "./virtual.ts";

/** The properties of a virtual list */
export interface VirtualListProps<T> {
  /** The rows of the list, in their order */
  readonly items: readonly T[];
  /** This function gives the key object of a row. The list keeps the measured height of the row by it. */
  readonly keyOf: (item: T) => object;
  /** This function renders one row as an element `li`. `index` is the place of the row in `items`. */
  readonly render: (item: T, index: number) => ReactNode;
  /** The name of the list for a screen reader */
  readonly label: string;
  /** The style of the element `ol` */
  readonly style?: CSSProperties | undefined;
  /** The most height of the scroll box. The default is 70% of the height of the window. */
  readonly maxHeight?: string | number | undefined;
  /** The height estimate of a row before its first render, in px */
  readonly estimate?: number | undefined;
  /** A value that changes when the height of each row can change, for example the width or the display options */
  readonly layout?: unknown;
  /** This function loads the next page. The list calls it when its window is near the end of the rows. */
  readonly onNearEnd?: (() => void) | undefined;
}

/** This function gives the height of an element in px, or undefined when the DOM has no layout. */
const heightOf = (element: Element): number | undefined => {
  const height = element.getBoundingClientRect().height;
  return Number.isFinite(height) && height > 0 ? height : undefined;
};

/** The virtual list. Each row of `render` must be one element `li`, because the list measures the children of its `ol` in their order. */
export const VirtualList = <T,>({ items, keyOf, render, label, style, maxHeight = "70vh", estimate = ROW_ESTIMATE, layout, onNearEnd }: VirtualListProps<T>): ReactNode => {
  const box = useRef<HTMLDivElement | null>(null);
  const list = useRef<HTMLOListElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(FALLBACK_VIEWPORT);
  // The measured heights. A change of the layout makes a new map, so each row has the estimate again.
  const heights = useMemo(() => new WeakMap<object, number>(), [layout]);
  const [measured, setMeasured] = useState(0);
  const offsets = useMemo(() => rowOffsets(items.length, (i) => heights.get(keyOf(items[i] as T)) ?? estimate), [items, heights, measured, estimate]);
  const shown = virtualWindow(offsets, scrollTop, viewport);

  // The scroll place and the height of the viewport. A box with no layout keeps the fallback height.
  useEffect(() => {
    const element = box.current;
    if (element === null) return undefined;
    const read = (): void => {
      setScrollTop(element.scrollTop);
      if (element.clientHeight > 0) setViewport(element.clientHeight);
    };
    read();
    element.addEventListener("scroll", read, { passive: true });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(read) : undefined;
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", read);
      observer?.disconnect();
    };
  }, []);

  // The heights of the rendered rows: after each render, and when a row changes its height.
  const start = shown.start;
  useLayoutEffect(() => {
    const element = list.current;
    if (element === null) return undefined;
    const measure = (): void => {
      let changed = false;
      Array.from(element.children).forEach((child, k) => {
        const item = items[start + k];
        const height = heightOf(child);
        if (item === undefined || height === undefined) return;
        const key = keyOf(item);
        if (heights.get(key) !== height) {
          heights.set(key, height);
          changed = true;
        }
      });
      if (changed) setMeasured((n) => n + 1);
    };
    measure();
    if (typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver(measure);
    for (const child of Array.from(element.children)) observer.observe(child);
    return () => observer.disconnect();
  });

  // The next page, when the window is near the end. The view does nothing while a page loads or after the last page.
  const near = nearEnd(shown, items.length);
  useEffect(() => {
    if (near) onNearEnd?.();
  }, [near, items.length, onNearEnd]);

  return (
    <div ref={box} data-testid="virtual-list" style={{ maxHeight, overflowY: "auto", overflowAnchor: "none" }}>
      <ol ref={list} aria-label={label} style={{ ...style, paddingTop: shown.before, paddingBottom: shown.after }}>
        {items.slice(shown.start, shown.end).map((item, k) => render(item, shown.start + k))}
      </ol>
    </div>
  );
};
