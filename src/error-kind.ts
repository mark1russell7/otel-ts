/**
 * The entry `@mark1russell7/otel-ts/error-kind`: the kind of an error, and the action that it needs.
 *
 * Each shared library gives its errors a kind from a small set of words, for example `busy` or `refused`. A caller
 * then decides with the action of the kind, and not with a match on the text of a message. The span and the log record
 * of the error carry the kind as `error.type`, thus a query groups the errors by kind.
 *
 * - `withErrorKind(error, "busy")` puts a kind on an error. A library calls it where it makes or catches the error.
 * - `errorKind(error)` reads the kind and the action of an error, also from its causes.
 * - `errorType(error)` gives the value of `error.type`. It never holds data of the error.
 * - `failSpan(span, error)` marks a span as failed, with `error.type`.
 *
 * This entry depends on `@opentelemetry/api` only.
 *
 * @packageDocumentation
 */
import { SpanStatusCode, type Span } from "@opentelemetry/api";
import { ATTR_ERROR_TYPE, ERROR_TYPE_VALUE_OTHER } from "./semconv.js";

/**
 * The action that an error needs.
 *
 * - `retry`: the fault can go away alone. Do the same work again later, with a wait.
 * - `stop`: the same call fails again. The caller changes its call, or it goes on without the result.
 * - `report`: a person must act, because the program or its computer is at fault.
 */
export type ErrorAction = "retry" | "stop" | "report";

/** The common kinds of an error, each with its action. A library uses one of these before it adds its own kind. */
export const ERROR_KINDS = {
  /** The caller stopped the work */
  aborted: "stop",
  /** The other side has too much work, or a lock is held */
  busy: "retry",
  /** The work took more time than its limit */
  timeout: "retry",
  /** The other side gives no answer: no connection, or a cut connection */
  unavailable: "retry",
  /** The caller has no right to do this */
  refused: "stop",
  /** The input is not correct */
  invalid: "stop",
  /** The thing does not exist */
  "not-found": "stop",
  /** The thing exists already, or it changed since the caller read it */
  conflict: "stop",
  /** A resource is empty: memory, disk space or open files */
  exhausted: "report",
  /** The stored data is broken */
  corrupt: "report",
  /** The program has a fault */
  bug: "report",
} as const satisfies Readonly<Record<string, ErrorAction>>;

/** A common kind of an error */
export type CommonErrorKind = keyof typeof ERROR_KINDS;

/** The kind of an error and its action */
export interface ErrorFault {
  /** One word or a few words with hyphens, for example `read-only`. It never holds data: a name, an id or a message. */
  readonly kind: string;
  /** The action that the error needs */
  readonly action: ErrorAction;
}

/** The form of a kind. A value with another form can hold data, so it is not a kind. */
const KIND = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** The most characters of a kind */
const MAX_KIND_LENGTH = 40;

/** The form of the name of an error class. A name with another form can hold data. */
const ERROR_NAME = /^[A-Za-z_$][\w$.]{0,79}$/;

/** The most errors of a cause chain that `errorKind()` reads */
const MAX_CHAIN = 8;

/** The key of the kind on an error. Two copies of this package read the same key. */
const FAULT = Symbol.for("@mark1russell7/otel-ts/error-kind");

/** The kinds of the names of the errors of the platform */
const NAMES: Readonly<Record<string, CommonErrorKind>> = { AbortError: "aborted", TimeoutError: "timeout" };

/** The kinds of the codes of the errors of Node.js and of its fetch */
const CODES: Readonly<Record<string, CommonErrorKind>> = {
  ABORT_ERR: "aborted",
  EAGAIN: "busy",
  EBUSY: "busy",
  ETIMEDOUT: "timeout",
  UND_ERR_BODY_TIMEOUT: "timeout",
  UND_ERR_CONNECT_TIMEOUT: "timeout",
  UND_ERR_HEADERS_TIMEOUT: "timeout",
  EADDRNOTAVAIL: "unavailable",
  EAI_AGAIN: "unavailable",
  ECONNABORTED: "unavailable",
  ECONNREFUSED: "unavailable",
  ECONNRESET: "unavailable",
  EHOSTUNREACH: "unavailable",
  ENETUNREACH: "unavailable",
  ENOTFOUND: "unavailable",
  EPIPE: "unavailable",
  UND_ERR_CLOSED: "unavailable",
  UND_ERR_DESTROYED: "unavailable",
  UND_ERR_SOCKET: "unavailable",
  EACCES: "refused",
  EPERM: "refused",
  EINVAL: "invalid",
  ERR_INVALID_ARG_TYPE: "invalid",
  ERR_INVALID_ARG_VALUE: "invalid",
  ERR_INVALID_URL: "invalid",
  ENOENT: "not-found",
  EADDRINUSE: "conflict",
  EEXIST: "conflict",
  EDQUOT: "exhausted",
  EMFILE: "exhausted",
  ENFILE: "exhausted",
  ENOMEM: "exhausted",
  ENOSPC: "exhausted",
  ERR_WORKER_OUT_OF_MEMORY: "exhausted",
};

/** The value of `key` on `value`, or undefined when `value` is not an object or its getter throws */
function field(value: unknown, key: PropertyKey): unknown {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return undefined;
  try {
    return (value as Record<PropertyKey, unknown>)[key];
  } catch {
    return undefined;
  }
}

const isKind = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_KIND_LENGTH && KIND.test(value);
const isAction = (value: unknown): value is ErrorAction => value === "retry" || value === "stop" || value === "report";
const common = (kind: CommonErrorKind): ErrorFault => ({ kind, action: ERROR_KINDS[kind] });

/** The kind that a library put on this one error, with no read of its causes */
function declaredFault(error: unknown): ErrorFault | undefined {
  const fault = field(error, FAULT);
  const kind = field(fault, "kind");
  const action = field(fault, "action");
  return isKind(kind) && isAction(action) ? { kind, action } : undefined;
}

/** The kind of this one error from its name or its code, as the platform gives them */
function platformFault(error: unknown): ErrorFault | undefined {
  const name = field(error, "name");
  if (typeof name === "string" && Object.hasOwn(NAMES, name)) return common(NAMES[name] as CommonErrorKind);
  const code = field(error, "code");
  if (typeof code === "string" && Object.hasOwn(CODES, code)) return common(CODES[code] as CommonErrorKind);
  return undefined;
}

/**
 * This function puts a kind on `error` and gives the same error. The kind stays out of `Object.keys()` and of the
 * JSON of the error. A second call replaces the kind. An error that takes no property keeps no kind.
 *
 * @param error - The error that a library throws.
 * @param fault - A common kind, or a kind of the library with its action.
 * @throws TypeError when the kind is not lower-case words with hyphens, or when the action is not known.
 *
 * @example
 * ```ts
 * throw withErrorKind(new Error("The queue is full"), "busy");
 * throw withErrorKind(new Error("The file is read-only"), { kind: "read-only", action: "report" });
 * ```
 */
export function withErrorKind<E extends object>(error: E, fault: CommonErrorKind | ErrorFault): E {
  const given: unknown = fault;
  if (typeof given === "string" && !Object.hasOwn(ERROR_KINDS, given)) {
    throw new TypeError("The kind is not a common kind. Give a kind of the library with its action.");
  }
  const { kind, action } = typeof fault === "string" ? common(fault) : fault;
  if (!isKind(kind)) throw new TypeError(`A kind has lower-case words with hyphens, and ${MAX_KIND_LENGTH} characters or fewer`);
  if (!isAction(action)) throw new TypeError('The action of a kind is "retry", "stop" or "report"');
  // A frozen error takes no property. The error is more important than its kind, so this is not a throw.
  Reflect.defineProperty(error, FAULT, { value: { kind, action }, configurable: true, enumerable: false, writable: true });
  return error;
}

/**
 * This function gives the kind of `error` and its action, or undefined when no rule knows the error.
 *
 * It reads the error first, and then its chain of causes. For each one, the kind of `withErrorKind()` comes before
 * the name and the code of the platform (`AbortError`, `ECONNREFUSED`). The function never throws.
 */
export function errorKind(error: unknown): ErrorFault | undefined {
  let each = error;
  for (let depth = 0; depth < MAX_CHAIN && each !== undefined && each !== null; depth++) {
    const fault = declaredFault(each) ?? platformFault(each);
    if (fault !== undefined) return fault;
    each = field(each, "cause");
  }
  return undefined;
}

/**
 * This function gives the value of `error.type` for `error`: its kind, else the name of its class, else `_OTHER`.
 * A name that does not have the form of a class name can hold data, so it gives `_OTHER` too.
 */
export function errorType(error: unknown): string {
  const fault = errorKind(error);
  if (fault !== undefined) return fault.kind;
  const name = field(error, "name");
  return typeof name === "string" && ERROR_NAME.test(name) ? name : ERROR_TYPE_VALUE_OTHER;
}

/**
 * This function marks `span` as failed by `error`: the event `exception`, the status ERROR and `error.type`. An
 * `error.type` that the work set before stays, because the work knows its fault better. The function does not end the
 * span.
 */
export function failSpan(span: Span, error: unknown): void {
  const isError = error instanceof Error;
  if (field(field(span, "attributes"), ATTR_ERROR_TYPE) === undefined) span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
  span.recordException(isError ? error : String(error));
  span.setStatus({ code: SpanStatusCode.ERROR, ...(isError ? { message: error.message } : {}) });
}
