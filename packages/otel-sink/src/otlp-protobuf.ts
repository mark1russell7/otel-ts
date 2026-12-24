/**
 * The bodies of OTLP protobuf of traces, logs and metrics. This module decodes a body into the shape of OTLP JSON.
 * Thus the row decoders of OTLP JSON read the two formats, with the same checks.
 *
 * The messages below are a part of opentelemetry-proto: the fields that the sink reads, with their field numbers. The
 * decoder skips each other field. The package `protobufjs` reads the wire format. It checks each length, and it stops
 * at its limit of nesting.
 *
 * The signal of profiles is in development, and this module has no message for it.
 */

import protobuf from "protobufjs";
import { OtlpShapeError } from "./otlp.ts";

/** This media type is the type of a body of OTLP protobuf. */
export const PROTOBUF_TYPE = "application/x-protobuf";

// An enum of OTLP is a varint on the wire, thus each enum here is an int32.
const PROTO = `
syntax = "proto3";

message AnyValue {
  oneof value {
    string string_value = 1;
    bool bool_value = 2;
    int64 int_value = 3;
    double double_value = 4;
    ArrayValue array_value = 5;
    KeyValueList kvlist_value = 6;
    bytes bytes_value = 7;
  }
}
message ArrayValue { repeated AnyValue values = 1; }
message KeyValueList { repeated KeyValue values = 1; }
message KeyValue { string key = 1; AnyValue value = 2; }
message InstrumentationScope { string name = 1; string version = 2; }
message Resource { repeated KeyValue attributes = 1; }

message ExportTraceServiceRequest { repeated ResourceSpans resource_spans = 1; }
message ResourceSpans { Resource resource = 1; repeated ScopeSpans scope_spans = 2; }
message ScopeSpans { InstrumentationScope scope = 1; repeated Span spans = 2; }
message Span {
  bytes trace_id = 1;
  bytes span_id = 2;
  bytes parent_span_id = 4;
  string name = 5;
  int32 kind = 6;
  fixed64 start_time_unix_nano = 7;
  fixed64 end_time_unix_nano = 8;
  repeated KeyValue attributes = 9;
  repeated Event events = 11;
  repeated Link links = 13;
  Status status = 15;
}
message Event { fixed64 time_unix_nano = 1; string name = 2; repeated KeyValue attributes = 3; }
message Link { bytes trace_id = 1; bytes span_id = 2; repeated KeyValue attributes = 4; }
message Status { string message = 2; int32 code = 3; }

message ExportLogsServiceRequest { repeated ResourceLogs resource_logs = 1; }
message ResourceLogs { Resource resource = 1; repeated ScopeLogs scope_logs = 2; }
message ScopeLogs { InstrumentationScope scope = 1; repeated LogRecord log_records = 2; }
message LogRecord {
  fixed64 time_unix_nano = 1;
  int32 severity_number = 2;
  AnyValue body = 5;
  repeated KeyValue attributes = 6;
  bytes trace_id = 9;
  bytes span_id = 10;
  fixed64 observed_time_unix_nano = 11;
  string event_name = 12;
}

message ExportMetricsServiceRequest { repeated ResourceMetrics resource_metrics = 1; }
message ResourceMetrics { Resource resource = 1; repeated ScopeMetrics scope_metrics = 2; }
message ScopeMetrics { InstrumentationScope scope = 1; repeated Metric metrics = 2; }
message Metric { string name = 1; string unit = 3; Gauge gauge = 5; Sum sum = 7; Histogram histogram = 9; }
message Gauge { repeated NumberDataPoint data_points = 1; }
message Sum { repeated NumberDataPoint data_points = 1; int32 aggregation_temporality = 2; bool is_monotonic = 3; }
message Histogram { repeated HistogramDataPoint data_points = 1; int32 aggregation_temporality = 2; }
message NumberDataPoint {
  fixed64 start_time_unix_nano = 2;
  fixed64 time_unix_nano = 3;
  oneof value {
    double as_double = 4;
    sfixed64 as_int = 6;
  }
  repeated Exemplar exemplars = 5;
  repeated KeyValue attributes = 7;
}
message HistogramDataPoint {
  fixed64 start_time_unix_nano = 2;
  fixed64 time_unix_nano = 3;
  fixed64 count = 4;
  optional double sum = 5;
  repeated fixed64 bucket_counts = 6;
  repeated double explicit_bounds = 7;
  repeated Exemplar exemplars = 8;
  repeated KeyValue attributes = 9;
}
message Exemplar {
  fixed64 time_unix_nano = 2;
  oneof value {
    double as_double = 3;
    sfixed64 as_int = 6;
  }
  bytes span_id = 4;
  bytes trace_id = 5;
  repeated KeyValue filtered_attributes = 7;
}
`;

const { root } = protobuf.parse(PROTO, { keepCase: false });

/** The request message of each receiver path that takes protobuf */
const REQUESTS: ReadonlyMap<string, protobuf.Type> = new Map([
  ["/v1/traces", root.lookupType("ExportTraceServiceRequest")],
  ["/v1/logs", root.lookupType("ExportLogsServiceRequest")],
  ["/v1/metrics", root.lookupType("ExportMetricsServiceRequest")],
]);

/** The fields of bytes that OTLP JSON gives in hex. It gives each other field of bytes in base64. */
const HEX_FIELDS: ReadonlySet<string> = new Set(["traceId", "spanId", "parentSpanId"]);

/** This function gives a decoded value in the form of OTLP JSON. The limit of nesting of the decoder bounds its depth. */
const jsonValue = (value: unknown, field: string): unknown => {
  if (value instanceof Uint8Array) return Buffer.from(value).toString(HEX_FIELDS.has(field) ? "hex" : "base64");
  if (Array.isArray(value)) return value.map((item) => jsonValue(item, field));
  // The rows of the two formats are equal: a number that is not finite is null, as in the rows of OTLP JSON.
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonValue(item, key)]));
};

/** This function tells if the receiver path takes a body of OTLP protobuf. */
export const takesProtobuf = (path: string): boolean => REQUESTS.has(path);

/**
 * This function gives the body of an export of OTLP protobuf in the shape of OTLP JSON. It throws an `OtlpShapeError`
 * when the bytes are not the request message of the path.
 */
export const protobufBody = (path: string, bytes: Uint8Array): unknown => {
  const request = REQUESTS.get(path);
  if (request === undefined) throw new Error(`no protobuf message for ${path}`);
  let message: protobuf.Message;
  try {
    message = request.decode(bytes);
  } catch (error) {
    throw new OtlpShapeError(`the body is not OTLP protobuf: ${error instanceof Error ? error.message : String(error)}`);
  }
  // A time and a count of 64 bits stay exact as a string, as in OTLP JSON.
  return jsonValue(request.toObject(message, { longs: String }), "");
};
