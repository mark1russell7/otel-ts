/**
 * The span of a read or a write of a table that keeps what a person writes: the notes and the silences.
 */
import { SpanKind, SpanStatusCode, trace, type Span } from "@opentelemetry/api";
import { errorType } from "@mark1russell7/otel-ts/error-kind";
import { ATTR_DB_COLLECTION_NAME, ATTR_DB_OPERATION_NAME, ATTR_DB_QUERY_SUMMARY, ATTR_DB_SYSTEM_NAME, ATTR_ERROR_TYPE, DB_SYSTEM_NAME_VALUE_SQLITE } from "@mark1russell7/otel-ts/semconv";

const tracer = () => trace.getTracer("@mark1russell7/otel-sink");

/** This function runs one operation of a table in a client span of the database, and records its failure. */
export const inSpan = <T>(operation: string, collection: string, work: (span: Span) => T): T =>
  tracer().startActiveSpan(
    `${operation} ${collection}`,
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_SQLITE,
        [ATTR_DB_OPERATION_NAME]: operation,
        [ATTR_DB_COLLECTION_NAME]: collection,
        [ATTR_DB_QUERY_SUMMARY]: `${operation} ${collection}`,
      },
    },
    (span) => {
      try {
        return work(span);
      } catch (error) {
        span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        span.end();
      }
    },
  );
