/**
 * The links between the signals: from a record of one signal to the records of another signal. Logs, metrics, traces
 * and profiles give 12 directed links. Each link is data: its key, its precision and its state. A live link has a
 * function that gives the query of the API for one record. A link can have a fallback key for a record without its key.
 */
import type { ProfileView } from "./profiles.ts";
import type { ExemplarView, LogView, PointView, SpanView } from "./query.ts";

/** The signals of OpenTelemetry */
export const LINK_SIGNALS = ["logs", "metrics", "traces", "profiles"] as const;

/** One signal of OpenTelemetry */
export type LinkSignal = (typeof LINK_SIGNALS)[number];

/** The record of each signal in a result of the API */
export interface RecordOf {
  readonly logs: LogView;
  readonly metrics: PointView;
  readonly traces: SpanView;
  readonly profiles: ProfileView;
}

/**
 * The key of a link:
 * - `trace id`: the records with the same trace id.
 * - `resource and time`: the records of the same service in a window around the time of the record.
 * - `exemplar`: the trace id and the span id on a sample measurement of a metric point.
 * - `span id on sample`: the span id on each sample of a profile.
 */
export type LinkKey = "trace id" | "resource and time" | "exemplar" | "span id on sample";

/** One directed link between two signals */
export interface Link {
  readonly from: LinkSignal;
  readonly to: LinkSignal;
  readonly key: LinkKey;
  /** `exact`: the target records belong to the record. `window`: the target records are of the same service and time. */
  readonly precision: "exact" | "window";
  /** `live`: the sink follows the link. `missing`: the reason tells what it waits on. */
  readonly state: "live" | "missing";
  /** The reason of a missing link, or null for a live link */
  readonly reason: string | null;
  /** The key of a record that does not have the key of the link. That target has the precision `window`. */
  readonly fallback?: "resource and time";
  /** The exact key that the two signals can also have, and what it waits on. The link goes by its own key until then. */
  readonly exact?: { readonly key: LinkKey; readonly reason: string };
}

/**
 * The half width of the window of a link by resource and time, in milliseconds. The default export interval of the
 * metrics of OpenTelemetry is 60 s. Thus each record has at least one point of its service in the window.
 */
export const LINK_WINDOW_MS = 60_000;

const NO_SPAN_ON_SAMPLE = { key: "span id on sample", reason: "only a collector that records the active span gives a sample its span id" } as const;

/** The 12 directed links between the 4 signals */
export const LINKS: readonly Link[] = [
  { from: "logs", to: "traces", key: "trace id", precision: "exact", state: "live", reason: null },
  { from: "traces", to: "logs", key: "trace id", precision: "exact", state: "live", reason: null },
  { from: "traces", to: "metrics", key: "resource and time", precision: "window", state: "live", reason: null },
  // Only a sender that records exemplars gives the key. The OpenTelemetry SDK for JavaScript records none yet.
  { from: "metrics", to: "traces", key: "exemplar", precision: "exact", state: "live", reason: null, fallback: "resource and time" },
  { from: "logs", to: "metrics", key: "resource and time", precision: "window", state: "live", reason: null },
  { from: "metrics", to: "logs", key: "resource and time", precision: "window", state: "live", reason: null },
  { from: "traces", to: "profiles", key: "resource and time", precision: "window", state: "live", reason: null, exact: NO_SPAN_ON_SAMPLE },
  { from: "profiles", to: "traces", key: "resource and time", precision: "window", state: "live", reason: null, exact: NO_SPAN_ON_SAMPLE },
  { from: "logs", to: "profiles", key: "resource and time", precision: "window", state: "live", reason: null },
  { from: "profiles", to: "logs", key: "resource and time", precision: "window", state: "live", reason: null },
  { from: "metrics", to: "profiles", key: "resource and time", precision: "window", state: "live", reason: null },
  { from: "profiles", to: "metrics", key: "resource and time", precision: "window", state: "live", reason: null },
];

/** The time and the service of a record */
const placeOf = (signal: LinkSignal, record: RecordOf[LinkSignal]): { readonly service: string; readonly fromMs: number; readonly toMs: number } => {
  if (signal === "traces") {
    const span = record as SpanView;
    return { service: span.service, fromMs: span.startMs, toMs: span.startMs + span.durationMs };
  }
  if (signal === "profiles") {
    const profile = record as ProfileView;
    return { service: profile.service, fromMs: profile.timeMs, toMs: profile.timeMs + profile.durationMs };
  }
  const at = (record as LogView | PointView).timeMs;
  return { service: (record as LogView | PointView).service, fromMs: at, toMs: at };
};

const windowQuery = (signal: LinkSignal, record: RecordOf[LinkSignal]): string => {
  const place = placeOf(signal, record);
  const since = Math.floor(place.fromMs - LINK_WINDOW_MS);
  const until = Math.ceil(place.toMs + LINK_WINDOW_MS);
  return `service=${encodeURIComponent(place.service)}&since=${String(since)}&until=${String(until)}&limit=1000`;
};

/**
 * The exemplar that a link follows: the one with the largest value, for example the slowest request of a histogram of
 * durations. Of equal values, the newest one. A point with no exemplar gives `undefined`.
 */
const exemplarOf = (point: PointView): ExemplarView | undefined => {
  const rank = (exemplar: ExemplarView): number => exemplar.value ?? Number.NEGATIVE_INFINITY;
  let best: ExemplarView | undefined;
  for (const each of point.exemplars ?? [])
    if (best === undefined || rank(each) > rank(best) || (rank(each) === rank(best) && each.timeMs > best.timeMs)) best = each;
  return best;
};

/** The route of the records of each signal in a window */
const WINDOW_ROUTES: Readonly<Record<LinkSignal, string>> = {
  logs: "/api/logs",
  metrics: "/api/points?name=*&",
  traces: "/api/slowest",
  profiles: "/api/profiles",
};

/**
 * This function gives the target of a link for one record: the path and the query of the API that give the linked
 * records. It gives null for a missing link, and for a record with no key (a log with no trace id).
 *
 * A metric point with exemplars gives the trace of the exemplar with the largest value. A point with none gives the
 * fallback of the link: the traces of its service in the window.
 */
export const linkTarget = <F extends LinkSignal>(link: Link & { readonly from: F }, record: RecordOf[F]): string | null => {
  if (link.state === "missing") return null;
  if (link.key === "trace id") {
    const traceId = link.from === "logs" ? (record as LogView).traceId : (record as SpanView).traceId;
    return traceId === null ? null : `/api/trace?id=${traceId}`;
  }
  if (link.key === "exemplar") {
    const exemplar = exemplarOf(record as PointView);
    if (exemplar !== undefined) return `/api/trace?id=${exemplar.traceId}`;
  }
  const route = WINDOW_ROUTES[link.to];
  const query = windowQuery(link.from, record);
  return route.endsWith("&") ? `${route}${query}` : `${route}?${query}`;
};
