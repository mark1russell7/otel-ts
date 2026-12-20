/**
 * The protobuf form of one trace, as the trace API of Tempo gives it. Grafana asks for a trace by its id with
 * `Accept: application/protobuf`, and it reads the bytes as the message `tempopb.Trace` or `tempopb.TraceByIDResponse`.
 * Each of these messages holds the `ResourceSpans` of OTLP (`opentelemetry/proto/trace/v1/trace.proto`).
 *
 * This module has a small protobuf writer for these messages only. It has no reader and no schema compiler.
 */
import type { Value } from "./otlp.ts";

/** The wire types of protobuf that the writer uses */
const VARINT = 0;
const FIXED64 = 1;
const LENGTH = 2;

const utf8 = new TextEncoder();

/** A protobuf writer: each method adds one field of a message. */
export class ProtoWriter {
  private readonly parts: Uint8Array[] = [];
  private size = 0;

  private push(bytes: Uint8Array): void {
    this.parts.push(bytes);
    this.size += bytes.length;
  }

  /** This method adds the varint of an unsigned 64-bit value. A negative value is its two's complement, in 10 bytes. */
  private varint(value: bigint | number): void {
    let rest = BigInt.asUintN(64, BigInt(value));
    const bytes: number[] = [];
    while (rest >= 0x80n) {
      bytes.push(Number(rest & 0x7fn) | 0x80);
      rest >>= 7n;
    }
    bytes.push(Number(rest));
    this.push(Uint8Array.from(bytes));
  }

  private tag(field: number, wire: number): void {
    this.varint((field << 3) | wire);
  }

  /** This method adds a field of the varint type: an enum, a `bool`, an `int64` or a `uint32`. */
  uint(field: number, value: bigint | number): this {
    this.tag(field, VARINT);
    this.varint(value);
    return this;
  }

  /** This method adds a `fixed64` field, for example a time in nanoseconds. */
  fixed64(field: number, value: bigint): this {
    this.tag(field, FIXED64);
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigUint64(0, BigInt.asUintN(64, value), true);
    this.push(bytes);
    return this;
  }

  /** This method adds a `double` field. */
  double(field: number, value: number): this {
    this.tag(field, FIXED64);
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setFloat64(0, value, true);
    this.push(bytes);
    return this;
  }

  /** This method adds a `bytes` field. */
  bytes(field: number, value: Uint8Array): this {
    this.tag(field, LENGTH);
    this.varint(value.length);
    this.push(value);
    return this;
  }

  /** This method adds a `string` field. An empty text is the default, thus the method adds no field for it. */
  string(field: number, value: string): this {
    return value === "" ? this : this.bytes(field, utf8.encode(value));
  }

  /** This method adds a field of an embedded message. The function writes the fields of the message. */
  message(field: number, write: (inner: ProtoWriter) => void): this {
    const inner = new ProtoWriter();
    write(inner);
    return this.bytes(field, inner.finish());
  }

  /** This method gives the bytes of the message. */
  finish(): Uint8Array {
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const part of this.parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
}

/** The bytes of an id in hex digits. A text that is not hex gives no bytes. */
export const hexBytes = (hex: string): Uint8Array => (/^(?:[0-9a-fA-F]{2})+$/.test(hex) ? Uint8Array.from(hex.match(/../g)!.map((pair) => Number.parseInt(pair, 16))) : new Uint8Array());

/** This function writes a value as an `AnyValue` of OTLP. A whole number is an `int_value`, and null is an empty value. */
const anyValue = (w: ProtoWriter, value: Value): void => {
  if (typeof value === "string") w.bytes(1, utf8.encode(value));
  else if (typeof value === "boolean") w.uint(2, value ? 1 : 0);
  else if (typeof value === "number") {
    if (Number.isSafeInteger(value)) w.uint(3, value);
    else w.double(4, value);
  } else if (Array.isArray(value)) w.message(5, (list) => value.forEach((item: Value) => list.message(1, (inner) => anyValue(inner, item))));
  else if (value !== null) w.message(6, (list) => keyValues(list, 1, value as { readonly [key: string]: Value }));
};

/** This function writes each attribute as a `KeyValue` in the repeated field `field`. */
export const keyValues = (w: ProtoWriter, field: number, attributes: { readonly [key: string]: Value }): void => {
  for (const [key, value] of Object.entries(attributes)) w.message(field, (kv) => kv.string(1, key).message(2, (inner) => anyValue(inner, value)));
};

/** A span of a trace for the protobuf form, with its times in nanoseconds */
export interface ProtoSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentId: string | null;
  readonly name: string;
  /** The kind of the span, as the number of OTLP */
  readonly kind: number;
  readonly startNs: bigint;
  readonly endNs: bigint;
  readonly attributes: { readonly [key: string]: Value };
  readonly status: number;
  readonly statusMessage: string | null;
  readonly events: readonly { readonly timeNs: bigint; readonly name: string; readonly attributes: { readonly [key: string]: Value } }[];
  readonly links: readonly { readonly traceId: string; readonly spanId: string; readonly attributes: { readonly [key: string]: Value } }[];
}

/** The spans of one resource and one scope */
export interface ProtoBatch {
  readonly resource: { readonly [key: string]: Value };
  readonly scope: { readonly name: string; readonly version: string | null } | null;
  readonly spans: readonly ProtoSpan[];
}

/** This function writes one span as the message `Span` of OTLP. */
const span = (w: ProtoWriter, s: ProtoSpan): void => {
  w.bytes(1, hexBytes(s.traceId)).bytes(2, hexBytes(s.spanId));
  if (s.parentId !== null) w.bytes(4, hexBytes(s.parentId));
  w.string(5, s.name);
  if (s.kind !== 0) w.uint(6, s.kind);
  w.fixed64(7, s.startNs).fixed64(8, s.endNs);
  keyValues(w, 9, s.attributes);
  for (const event of s.events) w.message(11, (e) => (e.fixed64(1, event.timeNs).string(2, event.name), keyValues(e, 3, event.attributes)));
  for (const link of s.links) w.message(13, (l) => (l.bytes(1, hexBytes(link.traceId)).bytes(2, hexBytes(link.spanId)), keyValues(l, 4, link.attributes)));
  // The span always has a status message, also when it is empty. Grafana reads `Status` of `tempopb` as a pointer, and a
  // missing status gives a nil pointer in the trace view of Grafana.
  w.message(15, (st) => (st.string(2, s.statusMessage ?? ""), s.status !== 0 && st.uint(3, s.status)));
};

/** This function writes one batch as the message `ResourceSpans` of OTLP. */
const resourceSpans = (w: ProtoWriter, batch: ProtoBatch): void => {
  w.message(1, (r) => keyValues(r, 1, batch.resource));
  w.message(2, (scoped) => {
    // The scope is always there, also when it is empty, for the same reason as the status of a span.
    scoped.message(1, (sc) => batch.scope !== null && sc.string(1, batch.scope.name).string(2, batch.scope.version ?? ""));
    for (const s of batch.spans) scoped.message(2, (inner) => span(inner, s));
  });
};

/** This function gives the bytes of the message `tempopb.Trace`: its field 1 is the repeated `ResourceSpans`. */
export const traceProto = (batches: readonly ProtoBatch[]): Uint8Array => {
  const w = new ProtoWriter();
  for (const batch of batches) w.message(1, (inner) => resourceSpans(inner, batch));
  return w.finish();
};

/** This function gives the bytes of the message `tempopb.TraceByIDResponse`: its field 1 is the `Trace`. */
export const traceByIdProto = (batches: readonly ProtoBatch[]): Uint8Array => new ProtoWriter().bytes(1, traceProto(batches)).finish();
