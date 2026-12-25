/**
 * The trace ids and the span ids in the store: 16 and 8 bytes, not 32 and 16 hex digits. Thus a row, its index on the
 * trace and the delete of the row are smaller. The answers of the sink have the ids as lower-case hex digits.
 *
 * An id with an odd count of hex digits has no bytes. The receiver takes such an id, although OTLP does not permit it.
 * The store then keeps its text. Each function of this module knows the two forms, so a query finds the two forms.
 */

const BYTES = /^(?:[0-9a-f]{2})+$/i;

/**
 * This function gives the value of an id for a column of the store or for a parameter of a query. The value is the bytes
 * of the id, or its text when it has no bytes.
 */
export function idValue(id: string): Uint8Array | string;
export function idValue(id: string | null): Uint8Array | string | null;
export function idValue(id: string | null): Uint8Array | string | null {
  return id !== null && BYTES.test(id) ? Buffer.from(id, "hex") : id;
}

/** This function gives the count of bytes that an id takes in a column of the store. An id that is not there takes 0. */
export const idBytes = (id: string | null): number => (id === null ? 0 : BYTES.test(id) ? id.length / 2 : Buffer.byteLength(id, "utf8"));

/** This function gives the SQL of the text of an id column, for a result: lower-case hex digits, or null. */
export const idText = (column: string): string => `CASE typeof(${column}) WHEN 'blob' THEN lower(hex(${column})) ELSE ${column} END`;

/** This function gives the SQL of the stored form of an id that the statement has as text, for example from `json_each`. */
export const idOfText = (text: string): string => `coalesce(unhex(${text}), ${text})`;

/** The id columns of each table at the schema step to the bytes. A later step does not add its columns here, because an old file does not have them at that step. */
export const ID_COLUMNS: Readonly<Record<"spans" | "logs" | "events" | "span_links" | "samples", readonly string[]>> = {
  spans: ["trace_id", "span_id", "parent_id"],
  logs: ["trace_id", "span_id"],
  events: ["trace_id", "span_id"],
  span_links: ["trace_id", "span_id", "linked_trace_id", "linked_span_id"],
  samples: ["trace_id", "span_id"],
};
