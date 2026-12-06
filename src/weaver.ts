/**
 * The samples of OpenTelemetry Weaver from the OTLP JSON bodies of an export. `weaver registry live-check
 * --input-format json` reads a JSON array of these samples. It compares each sample with a registry of semantic
 * conventions. Its findings are an unknown attribute, event or metric, a wrong type, a value outside an enum and a
 * deprecated name. Thus a test captures the telemetry of real code, writes `weaverSamples(...)` to a file, and CI checks the
 * file against the registry.
 *
 * The module has no runtime import, so a test of a page can use it with no SDK.
 */
import type { AnyValue, KeyValue, LogsExport, MetricsExport, OtlpMetric, OtlpNumberPoint, OtlpResource, TracesExport } from "./otlp-json.js";

/** A value of an attribute in a sample: a primitive, or an array of primitives */
export type WeaverValue = string | number | boolean | readonly (string | number | boolean)[];

/** One attribute of a sample */
export interface WeaverAttribute {
  readonly name: string;
  readonly value: WeaverValue;
}

/** A resource: its attributes */
export interface WeaverResourceSample {
  readonly resource: { readonly attributes: readonly WeaverAttribute[] };
}

/** A log record. A record with an `event_name` is an event of the conventions. */
export interface WeaverLogSample {
  readonly log: {
    readonly event_name: string;
    readonly severity_number: number;
    readonly severity_text: string;
    readonly body: string;
    readonly attributes: readonly WeaverAttribute[];
  };
}

/** The kind of a span, in the words of Weaver */
export type WeaverSpanKind = "internal" | "server" | "client" | "producer" | "consumer";

/** A span: its name, its kind and its attributes */
export interface WeaverSpanSample {
  readonly span: { readonly name: string; readonly kind: WeaverSpanKind; readonly attributes: readonly WeaverAttribute[] };
}

/** The instrument of a metric, in the words of Weaver */
export type WeaverInstrument = "counter" | "updowncounter" | "gauge" | "histogram";

/** One data point of a metric. A histogram point has its count and its sum, and a number point has its value. */
export interface WeaverDataPoint {
  readonly attributes: readonly WeaverAttribute[];
  readonly value?: number;
  readonly count?: number;
  readonly sum?: number;
}

/** A metric: its name, instrument, unit and data points */
export interface WeaverMetricSample {
  readonly metric: { readonly name: string; readonly instrument: WeaverInstrument; readonly unit: string; readonly data_points: readonly WeaverDataPoint[] };
}

/** One sample of `weaver registry live-check` */
export type WeaverSample = WeaverResourceSample | WeaverLogSample | WeaverSpanSample | WeaverMetricSample;

/** The OTLP JSON body of an export of logs, traces or metrics */
export type OtlpExport = LogsExport | TracesExport | MetricsExport;

/** The kinds of OTLP (`SPAN_KIND_*`, from 1), in their order */
const SPAN_KINDS: readonly WeaverSpanKind[] = ["internal", "server", "client", "producer", "consumer"];

/** This function gives a numeric value of OTLP JSON (a number, or an int64 as a string) as a number. */
const otlpNumeric = (value: string | number | undefined): number | undefined => (value === undefined ? undefined : Number(value));

/** This function gives a primitive of an OTLP value. A list of keys and values and bytes become JSON or text. */
function primitiveOf(value: AnyValue | undefined): string | number | boolean | undefined {
  if (value === undefined) return undefined;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.intValue !== undefined) return Number(value.intValue);
  if (value.doubleValue !== undefined) return value.doubleValue;
  if (value.bytesValue !== undefined) return value.bytesValue;
  if (value.kvlistValue !== undefined) return JSON.stringify(value.kvlistValue);
  return undefined;
}

/** This function gives the value of an attribute: an array of primitives for an OTLP array, else a primitive. */
function valueOf(value: AnyValue | undefined): WeaverValue | undefined {
  if (value?.arrayValue === undefined) return primitiveOf(value);
  return (value.arrayValue.values ?? []).map(primitiveOf).filter((each): each is string | number | boolean => each !== undefined);
}

/** This function gives the attributes of a sample from OTLP pairs. A pair with no value is left out. */
function attributesOf(pairs: readonly KeyValue[] | undefined): WeaverAttribute[] {
  return (pairs ?? []).flatMap((pair) => {
    const value = valueOf(pair.value);
    return value === undefined ? [] : [{ name: pair.key, value }];
  });
}

/** This function gives the instrument of an OTLP metric. A sum is a counter when it is monotonic. */
function instrumentOf(metric: OtlpMetric): WeaverInstrument {
  if (metric.histogram) return "histogram";
  if (metric.gauge) return "gauge";
  return metric.sum?.isMonotonic === true ? "counter" : "updowncounter";
}

const numberPoint = (point: OtlpNumberPoint): WeaverDataPoint => {
  const value = point.asDouble ?? otlpNumeric(point.asInt);
  return { attributes: attributesOf(point.attributes), ...(value === undefined ? {} : { value }) };
};

/** This function gives the sample of an OTLP metric. */
function metricSample(metric: OtlpMetric): WeaverMetricSample {
  const histogram = (metric.histogram?.dataPoints ?? []).map((point): WeaverDataPoint => {
    const count = otlpNumeric(point.count);
    return { attributes: attributesOf(point.attributes), ...(count === undefined ? {} : { count }), ...(point.sum === undefined ? {} : { sum: point.sum }) };
  });
  const numbers = (metric.gauge?.dataPoints ?? metric.sum?.dataPoints ?? []).map(numberPoint);
  return { metric: { name: metric.name, instrument: instrumentOf(metric), unit: metric.unit ?? "", data_points: metric.histogram ? histogram : numbers } };
}

/**
 * This function gives the samples of Weaver of OTLP JSON bodies of logs, traces and metrics. First it gives one
 * sample for each distinct resource. Then it gives one for each log record, span and metric, in the order of the bodies. The JSON of the
 * array is the input of `weaver registry live-check --input-format json`.
 */
export function weaverSamples(exports: readonly OtlpExport[]): WeaverSample[] {
  const resources = new Map<string, WeaverResourceSample>();
  const signals: WeaverSample[] = [];
  const addResource = (resource: OtlpResource | undefined): void => {
    const attributes = attributesOf(resource?.attributes);
    if (attributes.length === 0) return;
    const sample: WeaverResourceSample = { resource: { attributes } };
    resources.set(JSON.stringify(sample), sample);
  };
  for (const body of exports) {
    for (const group of "resourceLogs" in body ? (body.resourceLogs ?? []) : []) {
      addResource(group.resource);
      for (const record of (group.scopeLogs ?? []).flatMap((scope) => scope.logRecords ?? [])) {
        const text = record.body === undefined ? "" : (primitiveOf(record.body) ?? "");
        signals.push({
          log: {
            event_name: record.eventName ?? "",
            severity_number: record.severityNumber ?? 0,
            severity_text: record.severityText ?? "",
            body: typeof text === "string" ? text : String(text),
            attributes: attributesOf(record.attributes),
          },
        });
      }
    }
    for (const group of "resourceSpans" in body ? (body.resourceSpans ?? []) : []) {
      addResource(group.resource);
      for (const span of (group.scopeSpans ?? []).flatMap((scope) => scope.spans ?? [])) {
        signals.push({ span: { name: span.name, kind: SPAN_KINDS[(span.kind ?? 1) - 1] ?? "internal", attributes: attributesOf(span.attributes) } });
      }
    }
    for (const group of "resourceMetrics" in body ? (body.resourceMetrics ?? []) : []) {
      addResource(group.resource);
      for (const metric of (group.scopeMetrics ?? []).flatMap((scope) => scope.metrics ?? [])) signals.push(metricSample(metric));
    }
  }
  return [...resources.values(), ...signals];
}
