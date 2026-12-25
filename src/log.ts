/**
 * The diagnostics of a library: one small logger with four levels.
 *
 * A library must not write to the console, and it must not start an SDK: the program chooses the SDK.
 * `diagnostics(name)` gives a logger that emits each record to the global logger provider of the API, in the active
 * context. Thus each record has the trace id and the span id of the active span. The program sends it with its other
 * logs. With no provider, a record goes to the no-op logger of the API.
 *
 * A library can make its logger when its module loads. Each record goes to the global logger provider of that moment.
 * Thus the records also arrive after the program registers a provider, or replaces one.
 *
 * This module depends on `@opentelemetry/api` and `@mark1russell7/text` only. Each text goes through the redaction of
 * the error record.
 */
import { context, isSpanContextValid, logs, SeverityNumber, trace, type Logger, type LoggerProvider } from "@opentelemetry/api";
import { errorLogAttributes, errorRecord, redactText, type ErrorRecord, type ErrorRecordOptions } from "./error-record.js";

/** The levels of a diagnostic */
export type DiagnosticLevel = "debug" | "info" | "warn" | "error";

/** The severity number and the severity text of each level */
export const DIAGNOSTIC_SEVERITY: Readonly<Record<DiagnosticLevel, { readonly number: SeverityNumber; readonly text: string }>> = {
  debug: { number: SeverityNumber.DEBUG, text: "DEBUG" },
  info: { number: SeverityNumber.INFO, text: "INFO" },
  warn: { number: SeverityNumber.WARN, text: "WARN" },
  error: { number: SeverityNumber.ERROR, text: "ERROR" },
};

/** The facts of a diagnostic: the type of the attributes of an error record. A text value goes through the redaction. */
export type DiagnosticAttributes = NonNullable<ErrorRecordOptions["attributes"]>;

/** The options of `diagnostics()` */
export interface DiagnosticsOptions {
  /** The version of the library, as the version of the scope of the logger */
  readonly version?: string;
  /**
   * The logger provider of the records. Default: the global logger provider of the API. A library leaves it out. A
   * program that holds its own provider, and does not register it, gives it here.
   */
  readonly provider?: LoggerProvider;
  /**
   * The emit of a record with no active span: a timer, a watch of files or the start of a process. The function starts
   * `emit` one time and gives its result. Give it a span, and each record has a trace id:
   * `(emit) => runInLinkedSpan("my.log", [], emit)` of `@mark1russell7/otel-ts/spans`. Default: the record has no trace id.
   */
  readonly withoutSpan?: <T>(emit: () => T) => T;
}

/** The logger of the diagnostics of one library */
export interface Diagnostics {
  /** The name of the scope of the logger: the name of the library */
  readonly name: string;
  debug(message: string, attributes?: DiagnosticAttributes): void;
  info(message: string, attributes?: DiagnosticAttributes): void;
  warn(message: string, attributes?: DiagnosticAttributes): void;
  /**
   * Emit a record of severity ERROR with the error record of `cause` in its attributes (`exception.type`,
   * `exception.message`, `otel_ts.error.record.id`). With no cause, the record is of the message. This function does not mark
   * the active span as failed: the caller of the library decides that. It gives the error record.
   */
  error(message: string, cause?: unknown, attributes?: DiagnosticAttributes): ErrorRecord;
  /**
   * This function tells if the provider takes the records of `level` in the active context. Use it before the
   * attributes of a diagnostic cost much to make.
   */
  enabled(level: DiagnosticLevel): boolean;
}

/** A copy of `attributes` with each text value through the redaction */
const redactAttributes = (attributes: DiagnosticAttributes): DiagnosticAttributes =>
  Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, typeof value === "string" ? redactText(value) : value]));

/**
 * This function gives the source of the logger of a scope. The logger of the option `provider` stays. With no option,
 * the source follows the global logger provider: a logger of the API keeps the first provider that it used.
 */
function loggerSource(name: string, { provider, version }: DiagnosticsOptions): () => Logger {
  if (provider !== undefined) {
    const own = provider.getLogger(name, version);
    return () => own;
  }
  let from: LoggerProvider | undefined;
  let logger: Logger;
  return () => {
    const global = logs.getLoggerProvider();
    if (global !== from) {
      logger = global.getLogger(name, version);
      from = global;
    }
    return logger;
  };
}

/**
 * This function gives the logger of the diagnostics of the library `name`. The function and its records do not
 * throw: a record that the provider does not take goes nowhere.
 */
export function diagnostics(name: string, options: DiagnosticsOptions = {}): Diagnostics {
  const current = loggerSource(name, options);
  const inSpan = <T>(write: () => T): T => {
    const active = trace.getSpanContext(context.active());
    return options.withoutSpan === undefined || (active !== undefined && isSpanContextValid(active)) ? write() : options.withoutSpan(write);
  };
  const enabled = (level: DiagnosticLevel): boolean =>
    current().enabled({ severityNumber: DIAGNOSTIC_SEVERITY[level].number, context: context.active() });
  const emit = (level: DiagnosticLevel, message: string, attributes: DiagnosticAttributes | undefined): void => {
    // The check comes before the span, so a record that goes nowhere makes no span.
    if (!enabled(level)) return;
    inSpan(() =>
      current().emit({
        severityNumber: DIAGNOSTIC_SEVERITY[level].number,
        severityText: DIAGNOSTIC_SEVERITY[level].text,
        body: redactText(message),
        ...(attributes === undefined ? {} : { attributes: redactAttributes(attributes) }),
        context: context.active(),
      }),
    );
  };
  return {
    name,
    debug: (message, attributes) => emit("debug", message, attributes),
    info: (message, attributes) => emit("info", message, attributes),
    warn: (message, attributes) => emit("warn", message, attributes),
    error: (message, cause, attributes) =>
      inSpan(() => {
        const from = context.active();
        const record = errorRecord(cause === undefined ? new Error(message) : cause, { from, ...(attributes === undefined ? {} : { attributes }) });
        current().emit({
          severityNumber: SeverityNumber.ERROR,
          severityText: DIAGNOSTIC_SEVERITY.error.text,
          body: redactText(message),
          attributes: errorLogAttributes(record),
          context: from,
        });
        return record;
      }),
    enabled,
  };
}
