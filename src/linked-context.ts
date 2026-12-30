/**
 * A context of OpenTelemetry that adds one value to another context with no copy of it.
 *
 * `setValue()` of the API copies a `Map` for each new value. A library that adds some values for each call pays for one
 * copy for each value. A linked context holds only the new value and a link to the context below it.
 */
import type { Context } from "@opentelemetry/api";

/**
 * The most links before the next value drops the hidden values. A loop that starts its next round in its own context adds
 * links in each round. The drop keeps only the newest value of each key, so the loop does not keep the values of its old
 * rounds. A context with many keys has a higher limit: two links for each key that the last drop kept.
 */
export const MAX_CONTEXT_LINKS = 32;

/**
 * The mark of a link. A program can hold two copies of this package, and each copy knows the links of the other one by the
 * mark. The number is the version of the fields: a change of `below`, `key`, `value`, `links` or `most` needs a new number.
 */
const LINK: unique symbol = Symbol.for("@mark1russell7/otel-ts/context link 1") as never;

/** One value over a context. For a reader, a key with the value `undefined` is the same as a key without a value. */
class LinkedContext implements Context {
  readonly [LINK] = true;
  readonly below: Context;
  readonly key: symbol;
  readonly value: unknown;
  /** The count of the links from this one down to the first context that is no link. */
  readonly links: number;
  /** The most links before the next value drops the hidden values. */
  readonly most: number;

  constructor(below: Context, key: symbol, value: unknown, most: number) {
    this.below = below;
    this.key = key;
    this.value = value;
    this.links = isLink(below) ? below.links + 1 : 1;
    this.most = most;
  }

  getValue(key: symbol): unknown {
    let at: Context = this;
    while (isLink(at)) {
      if (at.key === key) return at.value;
      at = at.below;
    }
    return at.getValue(key);
  }

  setValue(key: symbol, value: unknown): Context {
    return linkOver(this, key, value);
  }

  deleteValue(key: symbol): Context {
    return linkOver(this, key, undefined);
  }
}

/** This function tells if a context is a link, of this copy of the package or of another copy. */
function isLink(context: Context): context is LinkedContext {
  return (context as Partial<LinkedContext>)[LINK] === true;
}

/** This function adds one value over a context. At the limit of the links, it drops the hidden values first. */
function linkOver(below: Context, key: symbol, value: unknown): Context {
  if (!isLink(below)) return new LinkedContext(below, key, value, MAX_CONTEXT_LINKS);
  if (below.links < below.most) return new LinkedContext(below, key, value, below.most);
  return newestOver(below, key, value);
}

/**
 * This function adds one value over the newest value of each key, with one link for each key. A deleted key keeps its link
 * only when the context below all links has a value for it.
 */
function newestOver(from: LinkedContext, key: symbol, value: unknown): Context {
  const values = new Map<symbol, unknown>();
  let base: Context = from;
  for (; isLink(base); base = base.below) if (!values.has(base.key)) values.set(base.key, base.value);
  values.delete(key);
  const kept = [...values].filter(([name, held]) => held !== undefined || base.getValue(name) !== undefined);
  // Twice the kept keys: the next drop then comes after as many new values as this one copied
  const most = Math.max(MAX_CONTEXT_LINKS, 2 * (kept.length + 1));
  let at = base;
  for (const [name, held] of kept) at = new LinkedContext(at, name, held, most);
  return new LinkedContext(at, key, value, most);
}

/** A context with the values of another context. A value that a caller adds to it is a link. */
class LinkBase implements Context {
  private readonly from: Context;

  constructor(from: Context) {
    this.from = from;
  }

  getValue(key: symbol): unknown {
    return this.from.getValue(key);
  }

  setValue(key: symbol, value: unknown): Context {
    return linkOver(this.from, key, value);
  }

  deleteValue(key: symbol): Context {
    return linkOver(this.from, key, undefined);
  }
}

/**
 * This function gives a context with the values of `from`. `setValue()` of the result, and of each context after it, adds one
 * link and copies no map. Only the drop of the hidden values copies the links, at most one time for each 16 new values. Use it
 * where a hot path adds more than one value for each call.
 *
 * @example
 * ```ts
 * const inner = linkedContext(context.active()).setValue(CALL, call).setValue(SCOPE, scope);
 * context.with(inner, run);
 * ```
 */
export function linkedContext(from: Context): Context {
  return isLink(from) || from instanceof LinkBase ? from : new LinkBase(from);
}
