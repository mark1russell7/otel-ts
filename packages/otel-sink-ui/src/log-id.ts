/**
 * The id of a log record of the sink. The sink gives no id, so the id comes from the record: its time and a hash of its
 * content. A page writes the id into a link, and a server or a page finds the record with the same function. Thus this
 * module is an entry of its own, `./log-id`, with no view.
 *
 * Two records with the same time and the same content have the same id. A reader cannot see a difference between them.
 */
import { isRecord, numberOf, textOf } from "@mark1russell7/optional/read";
import { canonicalHash } from "@mark1russell7/rigor-generators";

/** The fields of the hash. The resource and the scope are not in it, because an older sink does not give them. */
const HASHED = ["service", "severity", "body", "traceId", "spanId", "attributes"] as const;

/** The count of the hexadecimal digits of the hash in an id */
const HASH_LENGTH = 16;

/** The form of an id: the time in milliseconds, then the start of the hash */
const LOG_ID = /^(\d+(?:\.\d+)?)-[0-9a-f]{16}$/;

/**
 * This function gives the id of a log record, `<time in milliseconds>-<hash>`. It takes a `LogRow` or a record as the
 * sink gives it. A value with no time or no service is not a log record and gives undefined.
 */
export const logRecordId = (record: unknown): string | undefined => {
  const timeMs = isRecord(record) ? numberOf(record, "timeMs") : undefined;
  if (!isRecord(record) || timeMs === undefined || !Number.isFinite(timeMs) || timeMs < 0 || textOf(record, "service") === undefined) return undefined;
  const content = Object.fromEntries(HASHED.map((field) => [field, record[field] ?? null]));
  return `${String(timeMs)}-${canonicalHash(content).slice(0, HASH_LENGTH)}`;
};

/** This function gives the time of an id in milliseconds, for a read of the records of that time. A text of another form gives undefined. */
export const logIdTime = (id: string): number | undefined => {
  const time = LOG_ID.exec(id)?.[1];
  return time === undefined ? undefined : Number(time);
};

/** This function finds the record of an id in a list of records, or gives undefined. */
export const findLogRecord = <T>(records: readonly T[], id: string): T | undefined => records.find((record) => logRecordId(record) === id);
