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
