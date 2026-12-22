/**
 * The parts that the sample routes share: the services, the reader of a number parameter, the window of a query and
 * the scanner of the sample routes `logql`, `promql` and `traceql`. The scanner is not a grammar of these languages: a
 * sink reads each query with the grammar of Grafana. It also has the row of a trace from its spans.
 */
import type { SeriesRow, SinkParams } from "./model.ts";
import { SPAN_STATUS, spanPerson, type SpanRow, type TraceRow } from "./traces.ts";

/** The services of the sample data */
export const SAMPLE_SERVICES: readonly ["checkout", "inventory", "gateway"] = ["checkout", "inventory", "gateway"];

/**
 * This function gives the row of a trace from its spans, in the order of their start. As in a sink, the root is the
 * span with no parent, or else the first span.
 */
export const traceRowOf = (spans: readonly SpanRow[]): TraceRow => {
  const root = spans.find((s) => s.parentId === null) ?? spans[0];
  const startMs = Math.min(...spans.map((s) => s.startMs));
  return {
    traceId: root?.traceId ?? "",
    service: root?.service ?? "",
    name: root?.name ?? "",
    startMs,
    durationMs: Math.max(...spans.map((s) => s.startMs + s.durationMs)) - startMs,
    spans: spans.length,
    failed: spans.filter((s) => s.status === SPAN_STATUS.error).length,
    services: [...new Set(spans.map((s) => s.service))].sort(),
    endusers: [...new Set(spans.flatMap((s) => spanPerson(s) ?? []))].sort(),
  };
};

/** This function gives the number of a parameter, or `undefined` when the query does not have it. */
export const numberParam = (params: SinkParams, key: string): number | undefined => {
  const value = params[key];
  return value === undefined ? undefined : Number(value);
};

/** This function tells if a name matches a pattern of the sink: one name, or a prefix with a last `*`. */
export const nameMatches = (name: string, pattern: string): boolean => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

/** The window of a sample query: its time range, its limit, its service filter and the times of its steps */
export interface SampleWindow {
  readonly since: number;
  readonly until: number;
  readonly limit: number;
  /** Only the records of this service, when it is given */
  readonly service: string | undefined;
  readonly stepMs: number;
  /** The times of the steps, from `since` to `until` */
  readonly times: readonly number[];
}

/**
 * This function reads the window of a sample query from its parameters, with the defaults of the sink: the last hour,
 * 100 rows, and a step that gives approximately 100 points.
 */
export const sampleWindow = (nowMs: number, params: SinkParams): SampleWindow => {
  const since = numberParam(params, "since") ?? nowMs - 3_600_000;
  const until = numberParam(params, "until") ?? nowMs;
  const stepMs = Math.max(1, numberParam(params, "step") ?? Math.max(1000, Math.ceil((until - since) / 100)));
  const service = params["service"];
  return {
    since,
    until,
    limit: numberParam(params, "limit") ?? 100,
    service: service === undefined ? undefined : String(service),
    stepMs,
    times: Array.from({ length: Math.max(0, Math.floor((until - since) / stepMs) + 1) }, (_, i) => since + i * stepMs),
  };
};

/** This function gives an answer of series in the shape of the sink: at most `limit` series, and `truncated`. */
export const seriesAnswer = (window: SampleWindow, series: readonly SeriesRow[]): unknown => ({
  kind: "series",
  stepMs: window.stepMs,
  series: series.slice(0, window.limit),
  truncated: series.length > window.limit,
});

/** A 400 answer of the sample, in the shape of a 400 answer of the routes `logql`, `promql` and `traceql` of the sink */
export interface SampleProblem {
  readonly problems: readonly string[];
  readonly position?: number;
}

const DURATION_MS: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** The scanner of one sample query. Each function reads at the position, and moves it past the text and its spaces. */
export interface Scanner {
  /** The position of the next character of the query */
  readonly at: () => number;
  /** This function takes the text of `re` at the position. It gives `undefined` when the text is not there. */
  readonly take: (re: RegExp) => RegExpExecArray | undefined;
  /** This function takes the text of `re`, or throws a refusal that names what the sample expects. */
  readonly need: (re: RegExp, expected: string) => RegExpExecArray;
  /** This function reads a quoted text. The escapes that JSON does not have get a refusal. */
  readonly quoted: () => string;
  /** This function compiles a regular expression of the query. `whole` matches all of a value, else a part of it. */
  readonly regex: (pattern: string, whole: boolean, position: number) => RegExp;
  /** This function reads the operator and the quoted value of a label matcher. It gives the test of a value. */
  readonly matcher: () => (value: string) => boolean;
  /** This function reads a range such as `[5m]`. It gives the range in milliseconds. */
  readonly range: () => number;
  /** This function gives the refusal of the sample at a position of the query. */
  readonly refusal: (expected: string, position: number) => SampleProblem;
}

/**
 * This function gives the scanner of a query. `subset` is the first part of each refusal: it tells which part of the
 * query language the sample answers. The scanner starts after the first spaces of the query.
 */
export const scannerOf = (query: string, subset: string): Scanner => {
  let at = 0;
  const refusal = (expected: string, position: number): SampleProblem => ({
    problems: [`${subset}. Here it expects ${expected} (at position ${position}).`],
    position,
  });
  const take = (re: RegExp): RegExpExecArray | undefined => {
    const sticky = new RegExp(re.source, "y");
    sticky.lastIndex = at;
    const match = sticky.exec(query) ?? undefined;
    if (match !== undefined) at = sticky.lastIndex + (/^\s*/.exec(query.slice(sticky.lastIndex))?.[0].length ?? 0);
    return match;
  };
  const need = (re: RegExp, expected: string): RegExpExecArray => {
    const match = take(re);
    if (match === undefined) throw refusal(expected, at);
    return match;
  };
  const quoted = (): string => {
    const start = at;
    const source = need(/"(?:[^"\\]|\\.)*"/, "a quoted text")[0];
    try {
      return String(JSON.parse(source));
    } catch {
      throw refusal("a quoted text with the escapes of JSON", start);
    }
  };
  const regex = (pattern: string, whole: boolean, position: number): RegExp => {
    try {
      return new RegExp(whole ? `^(?:${pattern})$` : pattern);
    } catch {
      throw refusal("a valid regular expression", position);
    }
  };
  const matcher = (): ((value: string) => boolean) => {
    const op = need(/=~|!~|!=|=/, "=, !=, =~ or !~")[0];
    const valueAt = at;
    const value = quoted();
    const pattern = op.endsWith("~") ? regex(value, true, valueAt) : undefined;
    return (text) => (pattern === undefined ? text === value : pattern.test(text)) === !op.startsWith("!");
  };
  const range = (): number => {
    const match = need(/\[(\d+)(ms|s|m|h|d)\]/, "a range such as [5m]");
    const ms = Number(match[1]) * (DURATION_MS[match[2] ?? "m"] ?? 60_000);
    if (ms < 1) throw refusal("a range from 1 ms", at);
    return ms;
  };
  take(/\s*/);
  return { at: () => at, take, need, quoted, regex, matcher, range, refusal };
};
