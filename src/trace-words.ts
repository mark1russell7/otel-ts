/**
 * The entry `@mark1russell7/otel-ts/trace-words`: the trace id and the span id of the active span as words at the end
 * of a text line. A service that prints its log as text then has the same ids in the line as in its log record, and a
 * search for the trace id finds the line.
 *
 * This entry depends on `@opentelemetry/api` only. It is not in `/context`, because `/node/context` loads `/context` in
 * each service. Thus only a program that imports this entry pays for its code.
 *
 * @packageDocumentation
 */
import { context, isSpanContextValid, trace, type Context } from "@opentelemetry/api";

/**
 * This function gives ` trace_id=<id> span_id=<id>` for the span of the active context (or `from`), with one space at
 * the start. With no span, or with a span context that is not valid, it gives the empty text.
 */
export function traceWords(from: Context = context.active()): string {
  const ids = trace.getSpanContext(from);
  return ids !== undefined && isSpanContextValid(ids) ? ` trace_id=${ids.traceId} span_id=${ids.spanId}` : "";
}

/**
 * This function gives a log that writes each line with the trace words of the active span at its end. A line with no
 * active span does not change. The log passes its other arguments through, for example a severity.
 *
 * @example
 * ```ts
 * const log = withTraceWords((line) => printer.line(line));
 * log("the job starts"); // the job starts trace_id=0af7651916cd43dd8448eb211c80319c span_id=b7ad6b7169203331
 * ```
 */
export function withTraceWords<Rest extends readonly unknown[]>(log: (line: string, ...rest: Rest) => void): (line: string, ...rest: Rest) => void {
  return (line, ...rest) => log(`${line}${traceWords()}`, ...rest);
}
