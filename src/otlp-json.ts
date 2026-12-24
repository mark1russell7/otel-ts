/**
 * The types of the OTLP/HTTP JSON bodies of logs, traces, metrics and profiles. A sender with no SDK (a browser, the
 * profile collector of `/node/profile`) and the sink that receives them (`@mark1russell7/otel-sink`) share these
 * types. The module has types only, and no code.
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

/**
 * A sample measurement of a metric point, in the JSON of OTLP. It names the span that was active at the measurement.
 * A sender that records no exemplars, for example the OpenTelemetry SDK for JavaScript, gives none.
 */
export interface OtlpExemplar {
  readonly timeUnixNano?: Nanos;
  readonly asDouble?: number;
  readonly asInt?: string | number;
  readonly traceId?: string;
  readonly spanId?: string;
  /** The attributes of the measurement that are not on the point, for example an id of high cardinality */
  readonly filteredAttributes?: readonly KeyValue[];
}

/** A point of a sum or a gauge, in the JSON of OTLP */
export interface OtlpNumberPoint {
  /** The time from which a cumulative sum counts: the value was 0 at that time */
  readonly startTimeUnixNano?: Nanos;
  readonly timeUnixNano?: Nanos;
  readonly attributes?: readonly KeyValue[];
  readonly asDouble?: number;
  readonly asInt?: string | number;
  readonly exemplars?: readonly OtlpExemplar[];
}

/** A point of a histogram, in the JSON of OTLP */
export interface OtlpHistogramPoint {
  /** The time from which a cumulative histogram counts: the count was 0 at that time */
  readonly startTimeUnixNano?: Nanos;
  readonly timeUnixNano?: Nanos;
  readonly attributes?: readonly KeyValue[];
  readonly count?: string | number;
  readonly sum?: number;
  readonly explicitBounds?: readonly number[];
  readonly bucketCounts?: readonly (string | number)[];
  readonly exemplars?: readonly OtlpExemplar[];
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
  readonly histogram?: { readonly dataPoints?: readonly OtlpHistogramPoint[]; readonly aggregationTemporality?: number };
}

/** The body of an export of metrics, in the JSON of OTLP */
export interface MetricsExport {
  readonly resourceMetrics?: readonly {
    readonly resource?: OtlpResource;
    readonly scopeMetrics?: readonly { readonly scope?: OtlpScope; readonly metrics?: readonly OtlpMetric[] }[];
  }[];
}

/**
 * A type of the values of a profile and its unit, in the JSON of OTLP profiles: two indexes into the string table of
 * the dictionary. For example (`cpu`, `nanoseconds`).
 */
export interface OtlpValueType {
  readonly typeStrindex?: number;
  readonly unitStrindex?: number;
}

/**
 * A sample of a profile, in the JSON of OTLP profiles (opentelemetry-proto 1.12.0, `v1development`). The stack, the
 * attributes and the link are indexes into the tables of the dictionary. The values and the times have one entry
 * for each occurrence of the sample, in the same order.
 */
export interface OtlpProfileSample {
  readonly stackIndex?: number;
  readonly attributeIndices?: readonly number[];
  readonly linkIndex?: number;
  readonly values?: readonly (string | number)[];
  readonly timestampsUnixNano?: readonly Nanos[];
}

/** A profile, in the JSON of OTLP profiles: the samples of one capture with one type of value */
export interface OtlpProfile {
  readonly sampleType?: OtlpValueType;
  readonly samples?: readonly OtlpProfileSample[];
  readonly timeUnixNano?: Nanos;
  readonly durationNano?: Nanos;
  readonly periodType?: OtlpValueType;
  /** The distance between two samples, in the type and the unit of `periodType` */
  readonly period?: string | number;
  /** 16 bytes in base64. All zero bytes is not a valid id. */
  readonly profileId?: string;
  readonly droppedAttributesCount?: number;
  readonly originalPayloadFormat?: string;
  readonly originalPayload?: string;
  readonly attributeIndices?: readonly number[];
}

/** A line of a location: the function, the line and the column, from 1. 0 is not known. */
export interface OtlpProfileLine {
  readonly functionIndex?: number;
  readonly line?: string | number;
  readonly column?: string | number;
}

/** A location of a stack frame, in the JSON of OTLP profiles. A frame of an inlined function has more than one line. */
export interface OtlpProfileLocation {
  readonly mappingIndex?: number;
  readonly address?: string | number;
  readonly lines?: readonly OtlpProfileLine[];
  readonly attributeIndices?: readonly number[];
}

/** A function, in the JSON of OTLP profiles: indexes into the string table, and the first line of the function */
export interface OtlpProfileFunction {
  readonly nameStrindex?: number;
  readonly systemNameStrindex?: number;
  readonly filenameStrindex?: number;
  readonly startLine?: string | number;
}

/** A binary or a script that a location is in, in the JSON of OTLP profiles */
export interface OtlpProfileMapping {
  readonly memoryStart?: string | number;
  readonly memoryLimit?: string | number;
  readonly fileOffset?: string | number;
  readonly filenameStrindex?: number;
  readonly attributeIndices?: readonly number[];
}

/** A link from samples to a span: the ids in hex, as in the JSON of the other signals */
export interface OtlpProfileLink {
  readonly traceId?: string;
  readonly spanId?: string;
}

/** An attribute of the dictionary, in the JSON of OTLP profiles: the key and the unit are indexes into the string table */
export interface OtlpKeyValueAndUnit {
  readonly keyStrindex?: number;
  readonly value?: AnyValue;
  readonly unitStrindex?: number;
}

/** A stack, in the JSON of OTLP profiles: indexes into the location table, the leaf frame first */
export interface OtlpProfileStack {
  readonly locationIndices?: readonly number[];
}

/**
 * The tables that the profiles of an export share. Entry 0 of each table is the zero value, and an index 0 means
 * "not set". Entry 0 of the string table is the empty string.
 */
export interface OtlpProfilesDictionary {
  readonly mappingTable?: readonly OtlpProfileMapping[];
  readonly locationTable?: readonly OtlpProfileLocation[];
  readonly functionTable?: readonly OtlpProfileFunction[];
  readonly linkTable?: readonly OtlpProfileLink[];
  readonly stringTable?: readonly string[];
  readonly attributeTable?: readonly OtlpKeyValueAndUnit[];
  readonly stackTable?: readonly OtlpProfileStack[];
}

/**
 * The body of an export of profiles, in the JSON of OTLP (opentelemetry-proto 1.12.0, `v1development`). The signal
 * is in development: the path is `/v1development/profiles`, and a later version of the format can change.
 */
export interface ProfilesExport {
  readonly resourceProfiles?: readonly {
    readonly resource?: OtlpResource;
    readonly scopeProfiles?: readonly { readonly scope?: OtlpScope; readonly profiles?: readonly OtlpProfile[]; readonly schemaUrl?: string }[];
    readonly schemaUrl?: string;
  }[];
  readonly dictionary?: OtlpProfilesDictionary;
}
