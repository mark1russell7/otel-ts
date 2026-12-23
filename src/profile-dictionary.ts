/**
 * The dictionary builder of the converters from V8 profiles to the JSON of OTLP profiles (opentelemetry-proto 1.12.0,
 * `v1development`). The CPU converter (`cpu-profile.ts`) and the heap converter (`heap-profile.ts`) use it, so the two
 * signals give the same functions, locations and stacks for the same call frames.
 *
 * - Each table of the dictionary has the zero value at index 0, and the string table has the empty string there.
 * - A function is one name, one file and one first line. A location is one function and one column.
 * - A stack is a list of locations, the leaf frame first, as OTLP has it.
 *
 * The module has no import of code: the types come from `otlp-json.ts`.
 */
import type { OtlpProfileFunction, OtlpProfileLink, OtlpProfileLocation, OtlpProfilesDictionary, OtlpProfileStack, OtlpValueType } from "./otlp-json.js";

/** A call frame of V8, as the CPU profiler and the sampling heap profiler give it. The line and the column count from 0. */
export interface V8CallFrame {
  readonly functionName: string;
  readonly scriptId?: string;
  readonly url: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
}

/** The name of the frame at the top of each path of a profile of V8 */
export const ROOT_FRAME = "(root)";

/** The name of a function with no name */
const ANONYMOUS = "(anonymous)";

/**
 * 16 random bytes in base64: the default id of a profile. The bytes come from `Math.random()`, as the ids of the
 * OpenTelemetry SDK do: the id is not a secret. The first use of `globalThis.crypto` loads Web Crypto, which is more
 * than 1 ms of CPU time in the first capture of a process.
 */
export function randomProfileId(): string {
  const bytes = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  return btoa(String.fromCharCode(...bytes));
}

/** A table that gives each new key the next index, from 1. Index 0 is the zero value of the table. */
class Interner<Value> {
  readonly values: Value[];
  readonly #indexes = new Map<string, number>();

  constructor(zero: Value) {
    this.values = [zero];
  }

  /** The index of `key`, with `make()` as its value when the key is new */
  index(key: string, make: () => Value): number {
    let index = this.#indexes.get(key);
    if (index === undefined) {
      index = this.values.length;
      this.values.push(make());
      this.#indexes.set(key, index);
    }
    return index;
  }
}

/** The tables of one export of OTLP profiles while a converter adds to them */
export class ProfileDictionary {
  readonly #strings = new Interner<string>("");
  readonly #functions = new Interner<OtlpProfileFunction>({});
  readonly #locations = new Interner<OtlpProfileLocation>({});
  readonly #stacks = new Interner<OtlpProfileStack>({});
  readonly #links = new Interner<OtlpProfileLink>({});

  /** The index of `value` in the string table. The empty string has index 0. */
  string(value: string): number {
    return value === "" ? 0 : this.#strings.index(value, () => value);
  }

  /** The type of values (`type`, `unit`), as two indexes into the string table */
  valueType(type: string, unit: string): OtlpValueType {
    return { typeStrindex: this.string(type), unitStrindex: this.string(unit) };
  }

  /** The index of the location of the call frame `frame`. A function with no name has the name `(anonymous)`. */
  location(frame: V8CallFrame): number {
    const name = frame.functionName === "" ? ANONYMOUS : frame.functionName;
    const line = frame.lineNumber + 1;
    const column = frame.columnNumber + 1;
    const functionIndex = this.#functions.index(`${name}\0${frame.url}\0${line}`, () => ({
      nameStrindex: this.string(name),
      systemNameStrindex: this.string(name),
      filenameStrindex: this.string(frame.url),
      startLine: line,
    }));
    return this.#locations.index(`${functionIndex}\0${column}`, () => ({ lines: [{ functionIndex, line, column }] }));
  }

  /** The index of the stack of the locations `locationIndices`, the leaf frame first */
  stack(locationIndices: number[]): number {
    return this.#stacks.index(locationIndices.join(","), () => ({ locationIndices }));
  }

  /** The index of the link to a span. No span has index 0. */
  link(span: { readonly traceId: string; readonly spanId: string } | undefined): number {
    return span === undefined ? 0 : this.#links.index(`${span.traceId}\0${span.spanId}`, () => ({ traceId: span.traceId, spanId: span.spanId }));
  }

  /** The tables, each with its zero value at index 0 */
  tables(): OtlpProfilesDictionary {
    return {
      mappingTable: [{}],
      locationTable: this.#locations.values,
      functionTable: this.#functions.values,
      linkTable: this.#links.values,
      stringTable: this.#strings.values,
      attributeTable: [{}],
      stackTable: this.#stacks.values,
    };
  }
}
