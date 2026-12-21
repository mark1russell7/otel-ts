/**
 * The hooks and helpers that each view uses. They give the colors of a theme, the width of an element, the load of a
 * query and the texts of a time and of a range.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { positionOf, problemOf, type Page, type TimeRange } from "./model.ts";
import { startTail, type Tail, type TailOptions, type TailState } from "./tail.ts";
import { startDraw, type PanelDraw } from "./telemetry.ts";

/**
 * The colors that the views read from a theme. The theme types of @grafana/data 13.3.2 come from its zod schemas.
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

/** The state of one query: loading, its data, or its problem */
export type Load<T> =
  | { readonly state: "loading" }
  | { readonly state: "done"; readonly data: T }
  /** `position` is the position of the problem in a LogQL, PromQL or TraceQL query, when the answer gives it. */
  | { readonly state: "failed"; readonly problem: string; readonly position: number | undefined };

/**
 * This hook starts a query again when one of its keys changes. A late answer of an older run is dropped. Each run is
 * the span `draw <panel>`: its queries are children of it, and it ends after React commits the data or the problem.
 */
export const useLoad = <T>(run: () => Promise<T>, keys: readonly unknown[], panel: string): Load<T> => {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  // The draw of the load that waits for its commit
  const settled = useRef<{ readonly load: Load<T>; readonly draw: PanelDraw } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const draw = startDraw(panel);
    setLoad({ state: "loading" });
    const settle = (next: Load<T>): void => {
      settled.current = { load: next, draw };
      setLoad(next);
    };
    draw.run(run).then(
      (data) => {
        if (live) settle({ state: "done", data });
        else draw.drop();
      },
      (error: unknown) => {
        if (!live) {
          draw.drop();
          return;
        }
        draw.fail(error);
        settle({ state: "failed", problem: problemOf(error), position: positionOf(error) });
      },
    );
    return () => {
      live = false;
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
export interface Pages<T> {
  /** The load of the first page */
  readonly load: Load<Page<T>>;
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
export const usePages = <T>(run: (cursor: string | undefined) => Promise<Page<T>>, keys: readonly unknown[], panel: string): Pages<T> => {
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

/**
 * This hook runs a live tail while `options` is given. It starts the tail again when one of its keys changes, and it
 * stops the tail when the view goes or `options` becomes undefined.
 */
export const useTail = (options: Omit<TailOptions, "onChange"> | undefined, keys: readonly unknown[]): LiveTail => {
  const [state, setState] = useState<TailState | undefined>(undefined);
  const tail = useRef<Tail | undefined>(undefined);
  useEffect(() => {
    if (options === undefined) {
      setState(undefined);
      return undefined;
    }
    const live = startTail({ ...options, onChange: setState });
    tail.current = live;
    setState(live.state());
    return () => {
      live.stop();
      tail.current = undefined;
    };
    // The keys are the inputs of the tail. The first rows are not a key: a new answer does not start the tail again.
  }, [options === undefined, ...keys]);
  return { state, pause: () => tail.current?.pause(), resume: () => tail.current?.resume() };
};

export const timeText = (ms: number): string => {
  const d = new Date(ms);
  const pad = (n: number, w = 2): string => String(n).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};

/** The text of an absolute range: the date and the time of its start and of its end */
export const rangeText = ({ fromMs, toMs }: TimeRange): string => {
  const text = (ms: number): string => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${timeText(ms)}`;
  };
  return `${text(fromMs)} – ${text(toMs)}`;
};
