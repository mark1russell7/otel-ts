/**
 * The links between the signals of the views: one click from a record of one signal to the records of another
 * signal. A span opens its logs, its metrics and its profiles. A log record opens its trace, its metrics and its
 * profiles. A series opens the traces and the logs of its service near its largest value. A derived field turns a part
 * of a log body into a link. Each link is a `ViewLink`: the page opens it as one view. It has no React and no browser
 * API, so the tests run it in Node.js.
 */
import type { ViewLink } from "./link.ts";
import { selectorOf } from "./log-filter.ts";
import type { LogRow, SeriesRow, TabId } from "./model.ts";

/** The key that a link follows */
export type CorrelationKey = "trace id" | "service and time" | "exemplar" | "span id on sample" | "derived field";

/** One directed link between two signals of the views */
export interface Correlation {
  readonly from: TabId;
  readonly to: TabId;
  readonly key: CorrelationKey;
  /** `works`: a click opens the target. `missing`: the note tells what the link waits on. */
  readonly state: "works" | "missing";
  /** The control that opens the link, or the reason of a missing link */
  readonly note: string;
}

const BY_TABS = "the tabs: each tab keeps the service and the time range";

/** Each link between the four signals of the views. The tests check that each link that works has its function here. */
export const CORRELATIONS: readonly Correlation[] = [
  { from: "logs", to: "traces", key: "trace id", state: "works", note: "the Trace button of a line, and the trace id and the span id in the details of a record" },
  { from: "logs", to: "traces", key: "derived field", state: "works", note: "a trace id that a derived field finds in the body: the Trace button of a line and the Links of the details" },
  { from: "traces", to: "logs", key: "trace id", state: "works", note: "the Logs button of a trace, and the Logs button of a span: its service, its trace id and its time" },
  { from: "traces", to: "metrics", key: "service and time", state: "works", note: "the Metrics button of a span: the metrics of its service at its time" },
  { from: "metrics", to: "traces", key: "service and time", state: "works", note: "the Traces button of a series: the traces of its service near its largest value" },
  { from: "metrics", to: "traces", key: "exemplar", state: "works", note: "a click on a mark of a chart: the trace and the span of the exemplar" },
  { from: "traces", to: "profiles", key: "service and time", state: "works", note: "the Profiles button of a span: the profiles of its service at its time" },
  { from: "traces", to: "profiles", key: "span id on sample", state: "works", note: "the Flame graph button of a span: the samples that ran in the span, when the collector records the active span" },
  { from: "profiles", to: "traces", key: "service and time", state: "works", note: BY_TABS },
  { from: "profiles", to: "traces", key: "span id on sample", state: "works", note: "a click on a span of the list below the flame graph, when the collector records the active span" },
  { from: "logs", to: "metrics", key: "service and time", state: "works", note: "the Metrics button in the details of a record" },
  { from: "metrics", to: "logs", key: "service and time", state: "works", note: "the Logs button of a series: the logs of its service near its largest value" },
  { from: "logs", to: "profiles", key: "service and time", state: "works", note: "the Profiles button in the details of a record" },
  { from: "profiles", to: "logs", key: "service and time", state: "works", note: BY_TABS },
  { from: "metrics", to: "profiles", key: "service and time", state: "works", note: BY_TABS },
  { from: "profiles", to: "metrics", key: "service and time", state: "works", note: BY_TABS },
];

/**
 * The time before and after a record that a link by time adds, in milliseconds. The default export interval of the
 * metrics of OpenTelemetry is 60 s. Thus the window has a point of the service. The sink links its records with the
 * same window.
 */
export const CORRELATION_WINDOW_MS = 60_000;

/** The time and the service of a span, as a link reads it */
export interface SpanPlace {
  readonly traceId: string;
  readonly spanId: string;
  readonly service: string;
  readonly startMs: number;
  readonly durationMs: number;
}

/** The time of a whole trace, as a link reads it */
export interface TracePlace {
  readonly traceId: string;
  readonly startMs: number;
  readonly durationMs: number;
}

/** This function gives the absolute range of a link: the time from `fromMs` to `toMs`, with `marginMs` before and after. */
export const windowOf = (fromMs: number, toMs: number, marginMs: number = CORRELATION_WINDOW_MS): { readonly from: number; readonly to: number } => ({
  from: Math.max(0, Math.floor(Math.min(fromMs, toMs) - marginMs)),
  to: Math.ceil(Math.max(fromMs, toMs) + marginMs),
});

/** The service of a link: an empty service gives no service field, thus all services. */
const serviceOf = (service: string): { readonly service?: string } => (service === "" ? {} : { service });

/**
 * This function gives the LogQL query of the log records of a trace: the records of `service` (all services when it is
 * empty) with the trace id. A sink reads the label `trace_id` as the trace id of a record, as Loki does.
 */
export const traceLogsQuery = (traceId: string, service: string = ""): string => `${selectorOf(service)} | trace_id=${JSON.stringify(traceId.toLowerCase())}`;

/** This function gives the link from a whole trace to its log records: each service, the trace id and the time of the trace. */
export const traceLogsLink = (trace: TracePlace): ViewLink => ({
  tab: "logs",
  ...windowOf(trace.startMs, trace.startMs + trace.durationMs),
  logql: traceLogsQuery(trace.traceId),
});

/** This function gives the link from a span to its log records: the service, the trace id and the time of the span. */
export const spanLogsLink = (span: SpanPlace): ViewLink => ({
  tab: "logs",
  ...serviceOf(span.service),
  ...windowOf(span.startMs, span.startMs + span.durationMs),
  logql: traceLogsQuery(span.traceId, span.service),
});

/** This function gives the link from a span to the metrics or the profiles of its service at its time. */
export const spanSignalLink = (span: SpanPlace, tab: "metrics" | "profiles"): ViewLink => ({
  tab,
  ...serviceOf(span.service),
  ...windowOf(span.startMs, span.startMs + span.durationMs),
});

/**
 * This function gives the link from a span to the flame graph of its own samples: the CPU samples with the id of the
 * span. The time is the time of the span with the window, because a profile that holds the span can start before it.
 */
export const spanFlameLink = (span: SpanPlace): ViewLink => ({ ...spanSignalLink(span, "profiles"), flameSpan: span.spanId.toLowerCase() });

/** This function gives the link from a log record to the metrics or the profiles of its service at its time. */
export const logSignalLink = (row: Pick<LogRow, "service" | "timeMs">, tab: "metrics" | "profiles"): ViewLink => ({
  tab,
  ...serviceOf(row.service),
  ...windowOf(row.timeMs, row.timeMs),
});

/** The labels of a series that name its service, in the order that a link reads them */
const SERVICE_LABELS = ["service", "service_name", "service.name", "job"] as const;

/** This function gives the service of a series: its label of the service, else `fallback`. */
export const seriesService = (labels: Readonly<Record<string, string>>, fallback: string = ""): string =>
  SERVICE_LABELS.map((name) => labels[name]).find((value) => value !== undefined && value !== "") ?? fallback;

/**
 * This function gives the link from a series to the traces or the logs of its service near its largest value: the
 * window has `stepMs` or `CORRELATION_WINDOW_MS` (the longer one) before and after the point. The service is the label
 * of the series, else the service of the page. A series with no finite point gives no link.
 */
export const seriesLink = (series: SeriesRow, stepMs: number, pageService: string, tab: "traces" | "logs"): ViewLink | undefined => {
  let peak: { readonly timeMs: number; readonly value: number } | undefined;
  for (const point of series.points) if (Number.isFinite(point.value) && (peak === undefined || point.value > peak.value)) peak = point;
  if (peak === undefined) return undefined;
  const service = seriesService(series.labels, pageService);
  return { tab, ...serviceOf(service), ...windowOf(peak.timeMs, peak.timeMs, Math.max(stepMs, CORRELATION_WINDOW_MS)) };
};

/**
 * A derived field: a regular expression on the body of a log record that gives a link, as the derived fields of the
 * Loki data source of Grafana. The first group of the expression gives the value, or the whole match when it has no
 * group.
 */
export interface DerivedField {
  /** The name of the link in the details of a record */
  readonly name: string;
  /** The regular expression, in the syntax of JavaScript */
  readonly pattern: string;
  /** When it is true, the value is a trace id of 32 hexadecimal digits, and the link opens that trace in the views. */
  readonly trace?: boolean | undefined;
  /**
   * The address of an outside link, with `${__value.raw}` for the value, as in Grafana. The value goes in with the
   * escapes of a URL part. Only an `http:` or `https:` address gives a link.
   */
  readonly url?: string | undefined;
}

/** One link that a derived field gives for a log record */
export interface DerivedLink {
  readonly name: string;
  readonly value: string;
  /** The trace that the link opens, in lower case, for a field with `trace` */
  readonly trace?: string;
  /** The outside address that the link opens, for a field with `url` */
  readonly href?: string;
}

/**
 * The derived fields of the views when a page gives none: a trace id after `trace_id`, `traceId`, `trace.id` or
 * `trace-id` and `=` or `:` in the body. A record whose OTLP trace id is empty then opens its trace from its body.
 */
export const DEFAULT_DERIVED_FIELDS: readonly DerivedField[] = [{ name: "Trace", pattern: String.raw`\b[Tt]race[_.-]?[Ii][Dd]["']?\s*[=:]\s*["']?([0-9a-fA-F]{32})\b`, trace: true }];

/** The most characters of a body that the derived fields read */
export const DERIVED_TEXT_LIMIT = 10_000;

/** The most links that the derived fields give for one record */
export const DERIVED_LINK_LIMIT = 20;

const TRACE_ID = /^[0-9a-f]{32}$/i;

/** The compiled expressions, by their pattern. An expression that does not compile is null. */
const compiled = new Map<string, RegExp | null>();

const expressionOf = (pattern: string): RegExp | null => {
  let re = compiled.get(pattern);
  if (re === undefined) {
    try {
      re = new RegExp(pattern, "g");
    } catch {
      re = null;
    }
    compiled.set(pattern, re);
  }
  return re;
};

/** This function gives the outside address of a value, or undefined when the address is not `http:` or `https:`. */
const hrefOf = (template: string, value: string): string | undefined => {
  const text = template.replaceAll("${__value.raw}", () => encodeURIComponent(value));
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
};

/**
 * This function gives the links of the derived fields for a text: one link for each match of each field, in the order
 * of the fields, with no two equal links. It reads the first `DERIVED_TEXT_LIMIT` characters and gives at most
 * `DERIVED_LINK_LIMIT` links. A field whose expression does not compile, a trace field whose value is not a trace id
 * and an address that is not `http:` or `https:` give no link.
 */
export const derivedLinks = (text: string, fields: readonly DerivedField[] = DEFAULT_DERIVED_FIELDS): readonly DerivedLink[] => {
  const links: DerivedLink[] = [];
  const seen = new Set<string>();
  const body = text.slice(0, DERIVED_TEXT_LIMIT);
  for (const field of fields) {
    const re = expressionOf(field.pattern);
    if (re === null) continue;
    for (const match of body.matchAll(re)) {
      if (links.length >= DERIVED_LINK_LIMIT) return links;
      const value = match[1] ?? match[0];
      if (value === "") continue;
      const trace = field.trace === true ? (TRACE_ID.test(value) ? value.toLowerCase() : undefined) : undefined;
      const href = field.url === undefined ? undefined : hrefOf(field.url, value);
      if (trace === undefined && href === undefined) continue;
      const key = `${field.name}\u0000${trace ?? ""}\u0000${href ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ name: field.name, value, ...(trace === undefined ? {} : { trace }), ...(href === undefined ? {} : { href }) });
    }
  }
  return links;
};

/** This function gives the trace of a log record: its OTLP trace id, else the first trace that a derived field finds in its body. */
export const recordTrace = (row: Pick<LogRow, "traceId" | "body">, fields: readonly DerivedField[] = DEFAULT_DERIVED_FIELDS): string | undefined =>
  row.traceId ?? derivedLinks(row.body, fields).find((link) => link.trace !== undefined)?.trace;
