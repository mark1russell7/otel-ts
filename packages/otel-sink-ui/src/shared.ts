/**
 * The hooks and helpers that each view uses. They give the colors of a theme, the width of an element, the load of a
 * query and the texts of a time and of a range.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { useEffect, useRef, useState, type RefObject } from "react";
import { positionOf, problemOf, type TimeRange } from "./model.ts";
import { startTail, type Tail, type TailOptions, type TailState } from "./tail.ts";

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

/** This hook starts a query again when one of its keys changes. A late answer of an older run is dropped. */
export const useLoad = <T>(run: () => Promise<T>, keys: readonly unknown[]): Load<T> => {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    run().then(
      (data) => live && setLoad({ state: "done", data }),
      (error: unknown) => live && setLoad({ state: "failed", problem: problemOf(error), position: positionOf(error) }),
    );
    return () => {
      live = false;
    };
    // The keys are the inputs of `run`.
  }, keys);
  return load;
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
