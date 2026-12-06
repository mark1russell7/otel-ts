/**
 * The types of the OTLP/HTTP JSON body of logs. A browser that sends log records with no SDK, and the sink that
 * receives them (`@mark1russell7/otel-sink`), share these types. The module has types only, and no code.
 *
 * OTLP JSON gives the ids of a trace and a span in hex, and each time in nanoseconds as a string.
 */

/** A value of an attribute, in the JSON of OTLP */
export interface AnyValue {
  readonly stringValue?: string;
  readonly boolValue?: boolean;
  readonly intValue?: string | number;
  readonly doubleValue?: number;
  readonly arrayValue?: { readonly values?: readonly AnyValue[] };
  readonly kvlistValue?: { readonly values?: readonly KeyValue[] };
  readonly bytesValue?: string;
}

/** An attribute, in the JSON of OTLP */
export interface KeyValue {
  readonly key: string;
  readonly value?: AnyValue;
}

/** A resource, in the JSON of OTLP */
export interface OtlpResource {
  readonly attributes?: readonly KeyValue[];
}

/** The instrumentation scope of a group of records, in the JSON of OTLP */
export interface OtlpScope {
  readonly name?: string;
  readonly version?: string;
}

/** A time in nanoseconds since the epoch, as OTLP JSON gives it */
export type Nanos = string | number | undefined;

/** A log record, in the JSON of OTLP */
export interface OtlpLogRecord {
  readonly timeUnixNano?: Nanos;
  readonly observedTimeUnixNano?: Nanos;
  readonly severityNumber?: number;
  /** The name of the severity, for example `ERROR` */
  readonly severityText?: string;
  readonly body?: AnyValue;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly attributes?: readonly KeyValue[];
  /** The name of the event of the record, for example `deploy.done`. A record with no event name is a plain log record. */
  readonly eventName?: string;
}

/** The body of an export of logs, in the JSON of OTLP */
export interface LogsExport {
  readonly resourceLogs?: readonly {
    readonly resource?: OtlpResource;
    readonly scopeLogs?: readonly { readonly scope?: OtlpScope; readonly logRecords?: readonly OtlpLogRecord[] }[];
  }[];
}

/** An event of a span at one time, in the JSON of OTLP, for example an exception */
export interface OtlpSpanEvent {
  readonly timeUnixNano?: Nanos;
  readonly name?: string;
  readonly attributes?: readonly KeyValue[];
}

/** A link from a span to a span of the same trace or of another trace, in the JSON of OTLP */
export interface OtlpSpanLink {
  readonly traceId?: string;
  readonly spanId?: string;
  readonly attributes?: readonly KeyValue[];
}

/**
 * A span, in the JSON of OTLP. The field `kind` is 1 (internal), 2 (server), 3 (client), 4 (producer) or 5 (consumer).
 * The code of the status is 0 (unset), 1 (ok) or 2 (error).
 */
export interface OtlpSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind?: number;
  readonly startTimeUnixNano?: Nanos;
  readonly endTimeUnixNano?: Nanos;
  readonly attributes?: readonly KeyValue[];
  readonly status?: { readonly code?: number; readonly message?: string };
  /** The events of the span, in the order of their times */
  readonly events?: readonly OtlpSpanEvent[];
  /** The links of the span to other spans */
  readonly links?: readonly OtlpSpanLink[];
}

/** The body of an export of traces, in the JSON of OTLP */
export interface TracesExport {
  readonly resourceSpans?: readonly {
    readonly resource?: OtlpResource;
    readonly scopeSpans?: readonly { readonly scope?: OtlpScope; readonly spans?: readonly OtlpSpan[] }[];
  }[];
}

/** A point of a sum or a gauge, in the JSON of OTLP */
export interface OtlpNumberPoint {
  readonly timeUnixNano?: Nanos;
  readonly attributes?: readonly KeyValue[];
  readonly asDouble?: number;
  readonly asInt?: string | number;
}

/** A point of a histogram, in the JSON of OTLP */
export interface OtlpHistogramPoint {
  readonly timeUnixNano?: Nanos;
  readonly attributes?: readonly KeyValue[];
  readonly count?: string | number;
  readonly sum?: number;
  readonly explicitBounds?: readonly number[];
  readonly bucketCounts?: readonly (string | number)[];
}

/** A metric, in the JSON of OTLP: a sum, a gauge or a histogram */
export interface OtlpMetric {
  readonly name: string;
  /** The unit, for example `By` or `{row}` */
  readonly unit?: string;
  readonly description?: string;
  /** A sum. A monotonic sum is a counter, and a sum that is not monotonic is an up-down counter. */
  readonly sum?: { readonly dataPoints?: readonly OtlpNumberPoint[]; readonly isMonotonic?: boolean; readonly aggregationTemporality?: number };
  readonly gauge?: { readonly dataPoints?: readonly OtlpNumberPoint[] };
  readonly histogram?: { readonly dataPoints?: readonly OtlpHistogramPoint[] };
}

/** The body of an export of metrics, in the JSON of OTLP */
export interface MetricsExport {
  readonly resourceMetrics?: readonly {
    readonly resource?: OtlpResource;
    readonly scopeMetrics?: readonly { readonly scope?: OtlpScope; readonly metrics?: readonly OtlpMetric[] }[];
  }[];
}
