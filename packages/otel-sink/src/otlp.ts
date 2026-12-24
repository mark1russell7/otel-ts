/**
 * The rows of an OTLP/HTTP JSON export: each span, log record and metric point as one row of the store. The
 * functions read only the parts of OTLP that the store keeps. They make no request and open no file.
 *
 * OTLP JSON gives the ids of a trace and a span in hex, and each time in nanoseconds as a string. A time of today
 * is past 2^53, so each time stays a `bigint`.
 *
 * OTLP protobuf and the JSON mapping of protobuf leave out an empty string. Thus a key or a name that is not there is
 * the empty string.
 *
 * Each row has its resource and its scope. The rows of one resource share one `ResourceRow` object, with the content
 * hash of its attributes. Thus the store keeps each resource once.
 */

import { canonicalJson, sha256Hex } from "@mark1russell7/rigor-generators";
import type { AnyValue, KeyValue, LogsExport, MetricsExport, Nanos, OtlpExemplar, OtlpResource, OtlpScope, OtlpSpan, TracesExport } from "@mark1russell7/otel-ts/otlp";

// Each sender of OTLP JSON (the browser entry /page-health of otel-ts, a sender with no SDK) shares these types with the sink
export type {
  AnyValue,
  KeyValue,
  LogsExport,
  MetricsExport,
  Nanos,
  OtlpExemplar,
  OtlpHistogramPoint,
  OtlpLogRecord,
  OtlpMetric,
  OtlpNumberPoint,
  OtlpResource,
  OtlpScope,
  OtlpSpan,
  OtlpSpanEvent,
  OtlpSpanLink,
  TracesExport,
} from "@mark1russell7/otel-ts/otlp";

/** The value of an attribute in the store */
export type Value = string | number | boolean | null | readonly Value[] | { readonly [key: string]: Value };

/** The resource of a row: the attributes of the resource as canonical JSON, and their content hash */
export interface ResourceRow {
  /** The SHA-256 of `attributes`, as 64 hex digits. The store keeps one resource for each hash. */
  readonly hash: string;
  /** The attributes, as canonical JSON text (RFC 8785, with the form of `JSON.stringify` for a lone surrogate) */
  readonly attributes: string;
}

/** The instrumentation scope of a row. An empty version is a scope with no version. */
export interface ScopeRow {
  readonly name: string;
  readonly version: string;
}

/** A link of a span to another span, as a part of the row of the span */
export interface SpanLinkRow {
  /** The trace of the linked span */
  readonly traceId: string;
  /** The linked span */
  readonly spanId: string;
  /** The attributes of the link, as JSON text */
  readonly attributes: string;
}

/** The resource and the scope of a row. A row without them (from an older sink) has neither. */
export interface RowContext {
  /** The resource, or null when the row has none */
  readonly resource?: ResourceRow | null | undefined;
  /** The scope, or null when the row has none */
  readonly scope?: ScopeRow | null | undefined;
}

/** A span as a row of the store */
export interface SpanRow extends RowContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentId: string | null;
  readonly service: string;
  readonly name: string;
  /** The kind of OTLP: 1 internal, 2 server, 3 client, 4 producer, 5 consumer, or null when it is not given */
  readonly kind: number | null;
  readonly startNs: bigint;
  readonly endNs: bigint;
  /** The status code of OTLP: 0 unset, 1 ok, 2 error */
  readonly status: number;
  /** The attributes, as JSON text */
  readonly attributes: string;
  /** The message of the status, or null when it is not given */
  readonly statusMessage?: string | null | undefined;
  /** The events of the span as JSON text: a list of `{ timeNs, name, attributes }`, with the time in a string. Null for no events. */
  readonly events?: string | null | undefined;
  /** The links of the span to other spans */
  readonly links?: readonly SpanLinkRow[] | undefined;
}

/** A log record as a row of the store */
export interface LogRow extends RowContext {
  readonly timeNs: bigint;
  readonly service: string;
  readonly severity: number | null;
  readonly body: string | null;
  readonly traceId: string | null;
  readonly spanId: string | null;
  readonly attributes: string;
  /** The event name, or null for a plain log record */
  readonly eventName: string | null;
}

/** A metric point as a row of the store */
export interface PointRow extends RowContext {
  readonly timeNs: bigint;
  readonly service: string;
  readonly metric: string;
  readonly attributes: string;
  /** The value of a sum or a gauge, or the sum of a histogram */
  readonly value: number | null;
  /** The count and the buckets of a histogram, as JSON text, or null for a sum or a gauge */
  readonly histogram: string | null;
  /** The unit of the metric in the form of UCUM, for example `s`, `By` or `{request}`. A metric with no unit has none. */
  readonly unit?: string;
  /**
   * The exemplars with a trace id, as JSON text: a list of `{ timeNs, value, traceId, spanId, attributes }`, with the
   * time in a string. Null for no such exemplar.
   */
  readonly exemplars?: string | null | undefined;
  /**
   * The time from which a counter or a histogram counts, from its sender. The value was 0 at that time, so PromQL counts
   * the first value of the series. A gauge, a sum that can go down and a delta have none. A start that is not before the
   * time of the point says nothing, thus such a point also has none.
   */
  readonly startNs?: bigint;
}

/** The service name of a resource without `service.name`, as in the SDK of OpenTelemetry */
export const UNKNOWN_SERVICE = "unknown_service";

/** This error tells that a body is not an export of OTLP. The receiver answers it with 400. */
export class OtlpShapeError extends Error {
  override readonly name = "OtlpShapeError";
}

/**
 * This function gives a double of OTLP JSON as a number, or null for a number that is not finite. JSON has no such number:
 * the JSON exporters of OpenTelemetry write null before 0.303, and the strings `NaN`, `Infinity` and `-Infinity` since.
 */
const doubleOf = (value: number | string | null | undefined): number | null => {
  if (value === undefined || value === null) return null;
  const double = Number(value);
  return Number.isFinite(double) ? double : null;
};

/** This function gives the value of an attribute of OTLP JSON. */
export const valueOf = (value: AnyValue | undefined): Value => {
  if (value === undefined || value === null) return null;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.intValue !== undefined) return Number(value.intValue);
  if (value.doubleValue !== undefined) return doubleOf(value.doubleValue);
  if (value.arrayValue !== undefined) return (value.arrayValue.values ?? []).map(valueOf);
  if (value.kvlistValue !== undefined) return attributesOf(value.kvlistValue.values);
  if (value.bytesValue !== undefined) return value.bytesValue;
  return null;
};

/** This function gives the attributes of OTLP JSON as one object. */
export const attributesOf = (list: readonly KeyValue[] = []): { readonly [key: string]: Value } =>
  Object.fromEntries(list.map(({ key, value }) => [key ?? "", valueOf(value)]));

/**
 * The service and the row of a resource. A resource with no attributes gives no row. The converter of profiles also
 * uses it. It is not part of the public API: the entry names the exports of this module one by one.
 */
export const resourceOf = (resource: OtlpResource | undefined): { readonly service: string; readonly resource: ResourceRow | null } => {
  const attributes = attributesOf(resource?.attributes);
  const name = attributes["service.name"];
  const service = typeof name === "string" && name !== "" ? name : UNKNOWN_SERVICE;
  if (Object.keys(attributes).length === 0) return { service, resource: null };
  // The form "json" of a lone surrogate: a resource with one is still a resource, not an error of the export
  const text = canonicalJson(attributes, { form: "json" });
  return { service, resource: { hash: sha256Hex(text), attributes: text } };
};

/** The row of a scope, or null for a scope with no name and no version. It is not part of the public API, as `resourceOf`. */
export const scopeOf = (scope: OtlpScope | undefined): ScopeRow | null => {
  const name = typeof scope?.name === "string" ? scope.name : "";
  const version = typeof scope?.version === "string" ? scope.version : "";
  return name === "" && version === "" ? null : { name, version };
};

const ns = (text: Nanos, what: string): bigint => {
  if (text === undefined || text === "") return 0n;
  try {
    return BigInt(text);
  } catch {
    throw new OtlpShapeError(`${what} is not a time in nanoseconds: ${String(text)}`);
  }
};

const HEX = /^[0-9a-f]*$/i;
const id = (text: string | undefined, what: string): string | null => {
  if (text === undefined || text === "") return null;
  if (!HEX.test(text)) throw new OtlpShapeError(`${what} is not hex: ${text}`);
  return text.toLowerCase();
};

const list = <T>(value: readonly T[] | undefined, what: string): readonly T[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new OtlpShapeError(`${what} is not a list`);
  return value;
};

/** The events of a span as JSON text, or null when it has none */
const spanEventsOf = (span: OtlpSpan): string | null => {
  const events = list(span.events, "events");
  if (events.length === 0) return null;
  return JSON.stringify(
    events.map((event) => ({
      timeNs: ns(event.timeUnixNano, "events.timeUnixNano").toString(),
      name: String(event.name ?? ""),
      attributes: attributesOf(event.attributes),
    })),
  );
};

/** The links of a span. A link without a trace id or a span id links to nothing, thus it has no row. */
const spanLinksOf = (span: OtlpSpan): SpanLinkRow[] => {
  const rows: SpanLinkRow[] = [];
  for (const link of list(span.links, "links")) {
    const traceId = id(link.traceId, "links.traceId");
    const spanId = id(link.spanId, "links.spanId");
    if (traceId !== null && spanId !== null) rows.push({ traceId, spanId, attributes: JSON.stringify(attributesOf(link.attributes)) });
  }
  return rows;
};

/** This function gives a row for each span of an export of traces, with its resource, its scope, its events and its links. */
export const spanRows = (body: TracesExport): SpanRow[] => {
  const rows: SpanRow[] = [];
  for (const { resource: given, scopeSpans } of list(body.resourceSpans, "resourceSpans")) {
    const { service, resource } = resourceOf(given);
    for (const { scope: givenScope, spans } of list(scopeSpans, "scopeSpans")) {
      const scope = scopeOf(givenScope);
      for (const span of list(spans, "spans")) {
        const traceId = id(span.traceId, "traceId");
        const spanId = id(span.spanId, "spanId");
        if (traceId === null || spanId === null) throw new OtlpShapeError("a span has no traceId or no spanId");
        const message = span.status?.message;
        rows.push({
          traceId,
          spanId,
          parentId: id(span.parentSpanId, "parentSpanId"),
          service,
          name: String(span.name ?? ""),
          kind: span.kind ?? null,
          startNs: ns(span.startTimeUnixNano, "startTimeUnixNano"),
          endNs: ns(span.endTimeUnixNano, "endTimeUnixNano"),
          status: span.status?.code ?? 0,
          attributes: JSON.stringify(attributesOf(span.attributes)),
          statusMessage: typeof message === "string" && message !== "" ? message : null,
          events: spanEventsOf(span),
          links: spanLinksOf(span),
          resource,
          scope,
        });
      }
    }
  }
  return rows;
};

/** The event name of a record: a string that is not empty, else null. Another type is an error of the shape. */
const eventNameOf = (value: unknown): string | null => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new OtlpShapeError("eventName must be a string");
  return value;
};

/** This function gives a row for each log record of an export of logs. A record without a time gets its observed time. */
export const logRows = (body: LogsExport): LogRow[] => {
  const rows: LogRow[] = [];
  for (const { resource: given, scopeLogs } of list(body.resourceLogs, "resourceLogs")) {
    const { service, resource } = resourceOf(given);
    for (const { scope: givenScope, logRecords } of list(scopeLogs, "scopeLogs")) {
      const scope = scopeOf(givenScope);
      for (const log of list(logRecords, "logRecords")) {
        const text = valueOf(log.body);
        const time = ns(log.timeUnixNano, "timeUnixNano");
        rows.push({
          timeNs: time === 0n ? ns(log.observedTimeUnixNano, "observedTimeUnixNano") : time,
          service,
          severity: log.severityNumber ?? null,
          body: text === null ? null : typeof text === "string" ? text : JSON.stringify(text),
          traceId: id(log.traceId, "traceId"),
          spanId: id(log.spanId, "spanId"),
          attributes: JSON.stringify(attributesOf(log.attributes)),
          eventName: eventNameOf(log.eventName),
          resource,
          scope,
        });
      }
    }
  }
  return rows;
};

/** The value of a number of OTLP JSON: a double or an integer, or null when it has none */
const otlpNumber = (given: { readonly asDouble?: number | string; readonly asInt?: string | number }): number | null =>
  doubleOf(given.asDouble) ?? (given.asInt === undefined ? null : Number(given.asInt));

/**
 * The most exemplars of one metric point that the sink keeps. A histogram of the SDK has one exemplar for each bucket at
 * most, and the default buckets are 16.
 */
export const MAX_POINT_EXEMPLARS: number = 16;

/** One exemplar of a point, as the column `exemplars` holds it */
interface StoredExemplar {
  readonly timeNs: string;
  readonly value: number | null;
  readonly traceId: string;
  readonly spanId: string | null;
  readonly attributes: ReturnType<typeof attributesOf>;
}

/**
 * This function gives at most `MAX_POINT_EXEMPLARS` exemplars of a point, in the order of the export. With more, it
 * keeps an even spread over the order of the values, then of the times. Thus it keeps the smallest value and the
 * largest value, and the link from a point to its trace follows the same exemplar.
 */
const spreadOf = (exemplars: readonly StoredExemplar[]): readonly StoredExemplar[] => {
  if (exemplars.length <= MAX_POINT_EXEMPLARS) return exemplars;
  const rank = (exemplar: StoredExemplar): number => exemplar.value ?? Number.NEGATIVE_INFINITY;
  const time = (exemplar: StoredExemplar): bigint => BigInt(exemplar.timeNs);
  const order = exemplars
    .map((exemplar, index) => ({ exemplar, index }))
    .sort((a, b) => rank(a.exemplar) - rank(b.exemplar) || (time(a.exemplar) < time(b.exemplar) ? -1 : time(a.exemplar) > time(b.exemplar) ? 1 : 0) || a.index - b.index);
  const last = order.length - 1;
  const chosen = new Set(Array.from({ length: MAX_POINT_EXEMPLARS }, (_, step) => order[Math.round((step * last) / (MAX_POINT_EXEMPLARS - 1))]?.index ?? 0));
  return exemplars.filter((_, index) => chosen.has(index));
};

/**
 * The exemplars of a point as JSON text, or null when none has a trace id. An exemplar with no trace id names no span,
 * thus the sink does not keep it. The sink keeps `MAX_POINT_EXEMPLARS` exemplars of each point at most (`spreadOf`).
 */
const exemplarsOf = (given: readonly OtlpExemplar[] | undefined): string | null => {
  const kept = list(given, "exemplars").flatMap((exemplar): StoredExemplar[] => {
    const traceId = id(exemplar.traceId, "exemplars.traceId");
    if (traceId === null) return [];
    return [
      {
        timeNs: ns(exemplar.timeUnixNano, "exemplars.timeUnixNano").toString(),
        value: otlpNumber(exemplar),
        traceId,
        spanId: id(exemplar.spanId, "exemplars.spanId"),
        attributes: attributesOf(exemplar.filteredAttributes),
      },
    ];
  });
  return kept.length === 0 ? null : JSON.stringify(spreadOf(kept));
};

/** The number of OTLP for the cumulative temporality: each value counts from the start time of its point */
const CUMULATIVE = 2;

/** This function gives the start of a cumulative point as the field `startNs` of its row, or no field. */
const startOf = (cumulative: boolean, point: { readonly startTimeUnixNano?: Nanos; readonly timeUnixNano?: Nanos }): { readonly startNs?: bigint } => {
  if (!cumulative || point.startTimeUnixNano === undefined) return {};
  const startNs = ns(point.startTimeUnixNano, "startTimeUnixNano");
  return startNs > 0n && startNs < ns(point.timeUnixNano, "timeUnixNano") ? { startNs } : {};
};

/** This function gives a row for each point of a sum, a gauge or a histogram of an export of metrics. */
export const pointRows = (body: MetricsExport): PointRow[] => {
  const rows: PointRow[] = [];
  for (const { resource: given, scopeMetrics } of list(body.resourceMetrics, "resourceMetrics")) {
    const { service, resource } = resourceOf(given);
    for (const { scope: givenScope, metrics } of list(scopeMetrics, "scopeMetrics")) {
      const scope = scopeOf(givenScope);
      for (const metric of list(metrics, "metrics")) {
        const unit = typeof metric.unit === "string" && metric.unit !== "" ? { unit: metric.unit } : {};
        const counter = metric.sum?.isMonotonic === true && metric.sum.aggregationTemporality === CUMULATIVE;
        const numbers = [
          ...list(metric.sum?.dataPoints, "sum.dataPoints").map((point) => ({ point, start: startOf(counter, point) })),
          ...list(metric.gauge?.dataPoints, "gauge.dataPoints").map((point) => ({ point, start: {} })),
        ];
        for (const { point, start } of numbers)
          rows.push({
            timeNs: ns(point.timeUnixNano, "timeUnixNano"),
            service,
            metric: metric.name ?? "",
            attributes: JSON.stringify(attributesOf(point.attributes)),
            value: otlpNumber(point),
            histogram: null,
            ...unit,
            ...start,
            exemplars: exemplarsOf(point.exemplars),
            resource,
            scope,
          });
        for (const point of list(metric.histogram?.dataPoints, "histogram.dataPoints"))
          rows.push({
            timeNs: ns(point.timeUnixNano, "timeUnixNano"),
            service,
            metric: metric.name ?? "",
            attributes: JSON.stringify(attributesOf(point.attributes)),
            value: doubleOf(point.sum),
            histogram: JSON.stringify({ count: Number(point.count ?? 0), explicitBounds: (point.explicitBounds ?? []).map(doubleOf), bucketCounts: (point.bucketCounts ?? []).map(Number) }),
            ...unit,
            ...startOf(metric.histogram?.aggregationTemporality === CUMULATIVE, point),
            exemplars: exemplarsOf(point.exemplars),
            resource,
            scope,
          });
      }
    }
  }
  return rows;
};
