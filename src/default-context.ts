import { diag, ROOT_CONTEXT } from "@opentelemetry/api";
import { contextKeyRule, contextWith } from "./context-keys.js";
import type { DefaultContext } from "./types.js";

/** Returns the values of the default context at this moment, for one span or one log record */
export type DefaultContextReader = () => Record<string, string>;

/**
 * The reader of the option `defaultContext` of `init()`. It throws for a key that is not defined, and for a fixed value
 * that `withContext` refuses, so a wrong option stops the start.
 *
 * The reader itself never throws: it runs at the start of each span and at each log record. A function that throws, or
 * that gives a wrong value, gives no attribute. The diagnostics of the API get one warning for each such key, with no
 * value in it.
 */
export function defaultContextReader(values: DefaultContext): DefaultContextReader {
  const entries = Object.entries(values);
  // contextWith has the rules of the keys and of the values. A function has no value yet, so only its key is checked.
  for (const [key, value] of entries) contextWith({ [key]: typeof value === "function" ? "" : value }, ROOT_CONTEXT);

  const told = new Set<string>();
  const tell = (key: string, cause: string): void => {
    if (told.has(key)) return;
    told.add(key);
    diag.warn(`otel-ts: the function of the key "${key}" in defaultContext ${cause}. The key is not on the record.`);
  };

  return () => {
    const read: Record<string, string> = {};
    for (const [key, source] of entries) {
      let value: unknown = source;
      if (typeof source === "function") {
        try {
          value = source();
        } catch {
          tell(key, "failed");
          continue;
        }
      }
      if (value === undefined || value === null) continue;
      const maxLength = contextKeyRule(key)?.maxLength ?? 0;
      if (typeof value === "string" && value.length <= maxLength) read[key] = value;
      else tell(key, `gave a value that is not a string of at most ${String(maxLength)} characters`);
    }
    return read;
  };
}
