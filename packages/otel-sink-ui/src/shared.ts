/**
 * The hooks and helpers that each view uses. They give the colors of a theme, the width of an element, the load of a
 * query and the texts of a time and of a range.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import type { Context as ParentContext } from "@opentelemetry/api";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type Context, type RefObject } from "react";
import { positionOf, problemOf, type Page } from "./model.ts";
import { BROWSER_ZONE, zonedClock, type ZoneChoice } from "./time-zone.ts";
import { startTail, type Tail, type TailOptions, type TailState } from "./tail.ts";
import { startDraw, type PanelDraw } from "./telemetry.ts";
import { tooOldOf, type TooOld } from "./too-old.ts";

/**
 * The colors that the views read from a theme. The theme types of @grafana/data 13.4.0 come from its zod schemas.
 * With the zod of the workspace, each color type is optional, and each badge color type is `never`. The function
 * createTheme fills each color at run time. Remove this reader when the types of a next Grafana version resolve.
 */
export interface Colors {
  readonly canvas: string;
  readonly text: string;
  readonly muted: string;
  readonly border: string;
  /** The color of the text of a link */
  readonly link: string;
}

export const colorsOf = (theme: GrafanaTheme2): Colors => {
  const c = theme.colors as unknown as {
    readonly background: { readonly canvas: string };
    readonly text: { readonly primary: string; readonly secondary: string; readonly link: string };
    readonly border: { readonly weak: string };
  };
  return { canvas: c.background.canvas, text: c.text.primary, muted: c.text.secondary, border: c.border.weak, link: c.text.link };
};

/** This hook gives the width of an element, and follows its changes. */
export const useWidth = (): [RefObject<HTMLDivElement | null>, number] => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver((entries) => setWidth(Math.floor(entries[0]?.contentRect.width ?? element.clientWidth)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
};

/** A load that failed, with its problem */
export interface FailedLoad {
  readonly state: "failed";
  readonly problem: string;
  /** The position of the problem in a LogQL, PromQL or TraceQL query, when the answer gives it */
  readonly position: number | undefined;
  /** The version that the query needs, when the sink is too old for it */
  readonly tooOld: TooOld | undefined;
}

/** The state of one query: loading, its data, or its problem */
export type Load<T> = { readonly state: "loading" } | { readonly state: "done"; readonly data: T } | FailedLoad;

/**
 * The count of the loads that run. The page reads it to skip an auto refresh while a load runs: a query function has
 * no way to cancel a fetch, so a refresh that starts at each tick would pile up slow loads.
 */
export interface LoadGate {
  /** The count of the loads that started and did not end or leave */
  pending: number;
}

/** The gate that `useLoad` counts in. A view that no page holds counts in a gate that nobody reads. */
export const LoadGateContext: Context<LoadGate> = createContext<LoadGate>({ pending: 0 });

/**
 * This hook starts a query again when one of its keys changes. A late answer of an older run is dropped, and it does
 * not count as a load that runs. Each run is the span `draw <panel>`: its queries are children of it, and it ends after
 * React commits the data or the problem. `from` gives the parent of that span. The default is the active context.
 */
export const useLoad = <T>(run: () => Promise<T>, keys: readonly unknown[], panel: string, from?: () => ParentContext): Load<T> => {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  const gate = useContext(LoadGateContext);
  // The draw of the load that waits for its commit
  const settled = useRef<{ readonly load: Load<T>; readonly draw: PanelDraw } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    // The load counts until it ends or the view leaves, whichever comes first.
    let counted = true;
    gate.pending++;
    const uncount = (): void => {
      if (counted) gate.pending--;
      counted = false;
    };
    const draw = startDraw(panel, { from: from?.() });
    setLoad({ state: "loading" });
    const settle = (next: Load<T>): void => {
      settled.current = { load: next, draw };
      setLoad(next);
    };
    let started: Promise<T>;
    try {
      started = draw.run(run);
    } catch (error) {
      uncount();
      draw.drop();
      throw error;
    }
    started.then(
      (data) => {
        uncount();
        if (live) settle({ state: "done", data });
        else draw.drop();
      },
      (error: unknown) => {
        uncount();
        if (!live) {
          draw.drop();
          return;
        }
        draw.fail(error);
        settle({ state: "failed", problem: problemOf(error), position: positionOf(error), tooOld: tooOldOf(error) });
      },
    );
    return () => {
      live = false;
      uncount();
      // A draw whose answer did not come yet, or did not draw yet, is dropped. A drawn draw is ended already.
      draw.drop();
    };
    // The keys are the inputs of `run`.
  }, keys);
  useEffect(() => {
    const open = settled.current;
    if (open?.load !== load) return;
    settled.current = undefined;
    open.draw.end();
  }, [load]);
  return load;
};

/** The pages of a list: the load of the first page, the rows of the pages so far, and the load of the next page */
export interface Pages<T, P extends Page<T> = Page<T>> {
  /** The load of the first page */
  readonly load: Load<P>;
  /** The rows of the first page and of each older page, in their order */
  readonly rows: readonly T[];
  /** The count of all the matches, from the first page, or undefined when the answer has no count */
  readonly total: number | undefined;
  /** The cursor of the next page, or null when the list has the last page */
  readonly next: string | null;
  /** The state of the load of an older page */
  readonly older: { readonly state: "idle" } | { readonly state: "loading" } | { readonly state: "failed"; readonly problem: string };
  /** This function loads the next page and adds its rows at the end. It does nothing while a page loads or with no next page. */
  readonly loadOlder: () => void;
}

interface Older<T> {
  /** The first page that the older pages follow. A new first page drops the older pages. */
  readonly of: Page<T>;
  readonly rows: readonly T[];
  readonly next: string | null;
  readonly older: Pages<T>["older"];
}

/**
 * This hook loads the first page of a list again when one of its keys changes, and gives the next pages on request.
 * `run` gives the page after a cursor, or the first page with no cursor. An answer for an old first page is dropped.
 * Each load is a span `draw <panel>`. The load of an older page has `otel_sink_ui.page` `older`.
 */
export const usePages = <P extends Page<unknown>>(run: (cursor: string | undefined) => Promise<P>, keys: readonly unknown[], panel: string): Pages<P["rows"][number], P> => {
  type T = P["rows"][number];
  const load = useLoad(() => run(undefined), keys, panel);
  const [state, setState] = useState<Older<T> | undefined>(undefined);
  const first = load.state === "done" ? load.data : undefined;
  const older = state !== undefined && state.of === first ? state : undefined;
  const next = older !== undefined ? older.next : (first?.next ?? null);
  // One array for each change of the pages, so a memo of the rows in a view does not run at each render
  const olderRows = older?.rows;
  const rows = useMemo(() => (first === undefined ? [] : olderRows === undefined ? first.rows : [...first.rows, ...olderRows]), [first, olderRows]);
  const loadOlder = (): void => {
    if (first === undefined || next === null || older?.older.state === "loading") return;
    const of = first;
    const rows = older?.rows ?? [];
    setState({ of, rows, next, older: { state: "loading" } });
    const draw = startDraw(panel, { page: "older" });
    draw.run(() => run(next)).then(
      (page) => {
        setState((now) => (now?.of !== of ? now : { of, rows: [...now.rows, ...page.rows], next: page.next, older: { state: "idle" } }));
        draw.end();
      },
      (error: unknown) => {
        draw.fail(error);
        setState((now) => (now?.of !== of ? now : { ...now, older: { state: "failed", problem: problemOf(error) } }));
        draw.end();
      },
    );
  };
  return {
    load,
    rows,
    total: first?.total,
    next,
    older: older?.older ?? { state: "idle" },
    loadOlder,
  };
};

/** The live tail of a view: its state, or undefined when it is off, and its pause and resume */
export interface LiveTail {
  readonly state: TailState | undefined;
  readonly pause: () => void;
  readonly resume: () => void;
}

/** This function tells if the page is hidden. With no document, it is not. */
export const pageHidden = (): boolean => globalThis.document?.visibilityState === "hidden";

/**
 * This hook runs a live tail while `options` is given. It starts the tail again when one of its keys changes, and it
 * stops the tail when the view goes or `options` becomes undefined. A hidden tab holds the polls until it shows again.
 */
export const useTail = (options: Omit<TailOptions, "onChange"> | undefined, keys: readonly unknown[]): LiveTail => {
  const [state, setState] = useState<TailState | undefined>(undefined);
  const tail = useRef<Tail | undefined>(undefined);
  useEffect(() => {
    if (options === undefined) {
      setState(undefined);
      return undefined;
    }
    const live = startTail({ hidden: pageHidden, ...options, onChange: setState });
    globalThis.document?.addEventListener("visibilitychange", live.shown);
    tail.current = live;
    setState(live.state());
    return () => {
      live.stop();
      globalThis.document?.removeEventListener("visibilitychange", live.shown);
      tail.current = undefined;
    };
    // The keys are the inputs of the tail. The first rows are not a key: a new answer does not start the tail again.
  }, [options === undefined, ...keys]);
  return { state, pause: () => tail.current?.pause(), resume: () => tail.current?.resume() };
};

/** The time zone of the views. The page gives it. The default is the zone of the browser. */
export const ZoneContext: Context<ZoneChoice> = createContext<ZoneChoice>(BROWSER_ZONE);

/** This hook gives the function that writes the time of day of an instant in the zone of the page: `HH:mm:ss.SSS`. */
export const useTimeText = (): ((ms: number) => string) => {
  const zone = useContext(ZoneContext);
  return useCallback((ms: number) => zonedClock(ms, zone), [zone]);
};

/**
 * The parts of the global styles of Grafana that @grafana/ui assumes, only inside the root of the views. The first is
 * border-box sizing. The second makes buttons take the text color of their parent: the legend items are buttons.
 * `:where` gives the rules no specificity, so each class of @grafana/ui wins over them.
 */
export const BOX_SIZING: string = [
  ":where([data-otel-sink-ui]), :where([data-otel-sink-ui]) *, :where([data-otel-sink-ui]) *::before, :where([data-otel-sink-ui]) *::after { box-sizing: border-box; }",
  ":where([data-otel-sink-ui]) :where(button) { color: inherit; font: inherit; }",
  ':where([data-otel-sink-ui]) [data-testid="log-volume"] .u-over { cursor: pointer; }',
].join("\n");
