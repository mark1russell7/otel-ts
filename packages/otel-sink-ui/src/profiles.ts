/**
 * The model of the profiles view. It has the parameters of the route `flame`, the decoder of its answer, and the layout
 * of the flame graph as rectangles. It also has the query and the decoder of the spans of one function. It has no React and no browser API, so the tests run it in Node.js.
 */
import { arrayOf, fieldOf, numberOf, textOf } from "@mark1russell7/optional/read";
import { valueText, type SinkParams, type TimeRange } from "./model.ts";
import { durationText, readSpan, type SpanRow } from "./traces.ts";

/** A node of a flame graph: a function, and the functions that it starts */
export interface FlameNode {
  readonly name: string;
  /** The path of the file of the function, with no home folder, or empty when it is not known */
  readonly file: string;
  /** The sum of the values of the samples whose leaf frame is this node */
  readonly self: number;
  /** The sum of the values of the samples whose stack goes through this node */
  readonly total: number;
  /** The functions that this function starts, the largest total first */
  readonly children: readonly FlameNode[];
}

/** The flame graph of the profiles of a time range, as the route `flame` gives it */
export interface FlameGraph {
  readonly sampleType: string;
  readonly sampleUnit: string;
  /** The count of the profiles in the time range */
  readonly profiles: number;
  readonly root: FlameNode;
}

/** A rectangle of the layout: a node, its row from the top, and its place and width as parts of the full width */
export interface FlameRect {
  readonly node: FlameNode;
  /** The row of the rectangle. The root is row 0. */
  readonly depth: number;
  /** The left edge, from 0 to 1 */
  readonly x: number;
  /** The width, from 0 to 1 */
  readonly width: number;
  /** The indexes of the children from the root to this node. The root has an empty path. */
  readonly path: readonly number[];
  /** True for the focused node and its parents: they fill the width */
  readonly focus: boolean;
}

/** The type and the unit of the values of a CPU profile, as the profile collector of otel-ts gives them */
export const CPU_TYPE = { type: "cpu", unit: "nanoseconds" } as const;

/** A kind of profile that the view offers: the type and the unit of its values, its label and what its values are */
export interface ProfileKind {
  readonly id: "cpu" | "alloc" | "inuse";
  readonly label: string;
  readonly type: string;
  readonly unit: string;
  /** The text of the tooltip of the choice */
  readonly description: string;
}

/** The kinds of profiles that the profile collector of otel-ts sends, in the order of the choice of the view */
export const PROFILE_KINDS: readonly [ProfileKind, ...ProfileKind[]] = [
  { id: "cpu", label: "CPU", ...CPU_TYPE, description: "The time that each function used the processor" },
  { id: "alloc", label: "Allocations", type: "alloc_space", unit: "bytes", description: "The bytes that each function allocated, also of the objects that are freed" },
  { id: "inuse", label: "Heap in use", type: "inuse_space", unit: "bytes", description: "The bytes that each function allocated and that are alive at the end of the profile" },
];

/** The id of a kind of profile. A link of the page and the option `profile` of a flame graph panel hold it. */
export type ProfileKindId = ProfileKind["id"];

/** The ids of the kinds of profiles, in the order of `PROFILE_KINDS` */
export const PROFILE_KIND_IDS: readonly ProfileKindId[] = PROFILE_KINDS.map(({ id }) => id);

/** This function gives the kind of profile of an id. An id that is not known, and no id, give the CPU. */
export const profileKindOf = (id: unknown): ProfileKind => PROFILE_KINDS.find((kind) => kind.id === id) ?? PROFILE_KINDS[0];

/** The deepest stack that the decoder reads. A deeper node is not read, so a bad answer cannot exhaust the stack. */
export const MAX_FLAME_DEPTH = 1024;

/** The narrowest rectangle of the layout, as a part of the full width. A narrower node and its children are not drawn. */
export const MIN_FLAME_WIDTH = 0.001;

/**
 * This function gives the parameters of the route `flame` for a time range, a service and the type of the values. With
 * `span`, the graph has only the samples of that span.
 */
export const flameParams = (range: TimeRange, service = "", kind: { readonly type: string; readonly unit: string } = CPU_TYPE, span?: string): SinkParams => ({
  since: Math.floor(range.fromMs),
  until: Math.ceil(range.toMs),
  limit: 1,
  type: kind.type,
  unit: kind.unit,
  ...(service === "" ? {} : { service }),
  ...(span === undefined ? {} : { span }),
});

const readNode = (value: unknown, depth: number): FlameNode | undefined => {
  const name = textOf(value, "name");
  const total = numberOf(value, "total");
  if (name === undefined || total === undefined || depth > MAX_FLAME_DEPTH) return undefined;
  return {
    name,
    file: textOf(value, "file") ?? "",
    self: numberOf(value, "self") ?? 0,
    total,
    children: arrayOf(value, "children", (child) => readNode(child, depth + 1)) ?? [],
  };
};

/** This function decodes the answer of the route `flame`. It gives undefined when the answer has no root. */
export const readFlame = (answer: unknown): FlameGraph | undefined => {
  const root = readNode(fieldOf(answer, "root"), 0);
  if (root === undefined) return undefined;
  return { sampleType: textOf(answer, "sampleType") ?? "", sampleUnit: textOf(answer, "sampleUnit") ?? "", profiles: numberOf(answer, "profiles") ?? 0, root };
};

/** This function gives the node at the end of a path, or the deepest node on the path when a later index is not valid. */
const along = (root: FlameNode, path: readonly number[]): { readonly chain: readonly FlameNode[]; readonly path: readonly number[] } => {
  const chain = [root];
  const valid: number[] = [];
  let node = root;
  for (const index of path) {
    const child = node.children[index];
    if (child === undefined) break;
    chain.push(child);
    valid.push(index);
    node = child;
  }
  return { chain, path: valid };
};

/**
 * This function gives the rectangles of a flame graph, the root at the top. `focus` is the path of the node that fills
 * the width. Its parents fill the width above it. Its children share its width by their totals. A node narrower
 * than `minWidth` is not in the result, and its children are also not.
 */
export const flameLayout = (root: FlameNode, focus: readonly number[] = [], minWidth: number = MIN_FLAME_WIDTH): FlameRect[] => {
  const { chain, path } = along(root, focus);
  const rects: FlameRect[] = chain.map((node, depth) => ({ node, depth, x: 0, width: 1, path: path.slice(0, depth), focus: true }));
  const top = chain[chain.length - 1] as FlameNode;
  if (top.total <= 0) return rects;
  const place = (node: FlameNode, depth: number, x: number, nodePath: readonly number[]): void => {
    let left = x;
    node.children.forEach((child, index) => {
      const width = child.total / top.total;
      if (width >= minWidth) {
        const childPath = [...nodePath, index];
        rects.push({ node: child, depth, x: left, width, path: childPath, focus: false });
        place(child, depth + 1, left, childPath);
      }
      left += width;
    });
  };
  place(top, chain.length, 0, path);
  return rects;
};

/** This function gives the text of a value in the unit of a profile, for example `3.46 ms` for nanoseconds. */
export const flameValueText = (value: number, unit: string): string => {
  if (unit === "nanoseconds") return durationText(value / 1e6);
  if (unit === "microseconds") return durationText(value / 1e3);
  if (unit === "milliseconds") return durationText(value);
  return unit === "" ? valueText(value) : `${valueText(value)} ${unit}`;
};

/** This function gives the part of `whole` that `value` is, as a percentage text, for example `12.5 %`. */
export const shareText = (value: number, whole: number): string => (whole <= 0 ? "0 %" : `${Number(((value / whole) * 100).toPrecision(3))} %`);

/** This function gives the hue of the color of a function, from 0 to 359: one name has one color in each graph. */
export const frameHue = (name: string): number => {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  // The warm hues, from red to yellow, as in the common flame graphs
  return hash % 50;
};

/** A span that ran during the profiles of a function, as the route `flame/spans` gives it */
export interface FlameSpanRow extends SpanRow {
  /** The time that the span shares with the profiles of the function, in milliseconds */
  readonly overlapMs: number;
  /** The sum of the values of the samples of the function that ran in the span. It is not present in a list by time window. */
  readonly total?: number;
}

/** The spans of a function: by the span ids of its samples, or by time window. A list by time window does not tell which span ran the function. */
export interface FlameSpans {
  /** The count of the profiles of the time range that have the function */
  readonly profiles: number;
  /** The count of the profiles that the list reads, the newest ones */
  readonly read: number;
  /** `exact`: the samples of the function name their spans. `window`: the spans ran at the time of the profiles. A sink from before the span ids gives no value, and its list is a window. */
  readonly precision?: "exact" | "window";
  /** The part of the values of the function that has a span id, from 0 to 1 */
  readonly linked?: number;
  /** The precision of a list by time window: the length of the longest profile that it reads, in milliseconds */
  readonly windowMs: number;
  /** The spans, the largest total or the longest overlap first */
  readonly spans: readonly FlameSpanRow[];
}

/** The most spans in the list of a function */
export const FLAME_SPANS_LIMIT = 50;

/** This function gives the function of a flame graph at the end of a path. The root is not a function, so it gives undefined. */
export const functionAt = (root: FlameNode, path: readonly number[]): FlameNode | undefined => {
  const { chain, path: valid } = along(root, path);
  return valid.length === 0 ? undefined : chain[chain.length - 1];
};

/** This function gives the parameters of the route `flame/spans`: the ones of the flame graph, and the function with its file. */
export const flameSpansParams = (node: Pick<FlameNode, "name" | "file">, range: TimeRange, service = "", kind: { readonly type: string; readonly unit: string } = CPU_TYPE, span?: string): SinkParams => ({
  ...flameParams(range, service, kind, span),
  limit: FLAME_SPANS_LIMIT,
  name: node.name,
  file: node.file,
});

/** This function decodes the answer of the route `flame/spans`. It gives undefined when the answer has no list of spans. */
export const readFlameSpans = (answer: unknown): FlameSpans | undefined => {
  const spans = arrayOf(answer, "spans", (value): FlameSpanRow | undefined => {
    const span = readSpan(value);
    const total = numberOf(value, "total");
    return span === undefined ? undefined : { ...span, overlapMs: Math.max(0, numberOf(value, "overlapMs") ?? 0), ...(total === undefined ? {} : { total }) };
  });
  if (spans === undefined) return undefined;
  const profiles = numberOf(answer, "profiles") ?? 0;
  const exact = textOf(answer, "precision") === "exact";
  return { profiles, read: numberOf(answer, "read") ?? profiles, precision: exact ? "exact" : "window", linked: exact ? (numberOf(answer, "linked") ?? 0) : 0, windowMs: numberOf(answer, "windowMs") ?? 0, spans };
};

/** This function gives the text of the precision of the list: the exact spans of the function, or a window of time. */
export const flameSpansText = (found: FlameSpans): string => {
  const read = `${found.read < found.profiles ? `the newest ${found.read} of ${found.profiles}` : found.profiles} ${found.profiles === 1 ? "profile" : "profiles"}`;
  return found.precision === "exact"
    ? `Precision: the exact spans, from the span ids of the samples (${read}). ${Math.round((found.linked ?? 0) * 100)} % of the values of this function have a span id.`
    : `Precision: a window of ${durationText(found.windowMs)}, not the exact spans. The samples have no span id. Each span in the list ran during a profile with this function (${read}).`;
};
