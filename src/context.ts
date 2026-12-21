/**
 * The entry `@mark1russell7/otel-ts/context`: the one call that adds context
 * ids, for browsers and Node.js (docs/CONTEXT-DESIGN.md, section 3).
 *
 * This entry depends on `@opentelemetry/api` only. It registers nothing: the
 * context manager, the propagators and the processors come from `init()` or
 * `startNodeTelemetry()`. Without a registered context manager, `withContext`
 * still runs its function, but the values do not stay after an `await`.
 *
 * - The keys are data: `defineContextKeys` names each key, its cardinality and
 *   where it may go. A key that no call defined is refused.
 * - The common keys (`COMMON_CONTEXT_KEYS`: `enduser.id`, `session.id`,
 *   `request.id`, `record.id`) are always defined. `extendContextKeys` adds
 *   the keys of a program part to them.
 * - A key with `propagate: "internal"` goes in the W3C baggage, so the
 *   propagator of otel-ts can send it on an internal call.
 * - A key with `propagate: "none"` stays in a context entry of its own. No
 *   baggage propagator sees it, so it never leaves the process.
 *
 * @packageDocumentation
 */
import { context, createContextKey, propagation, ROOT_CONTEXT, trace, type Context, type TextMapGetter } from "@opentelemetry/api";

const UNTRUSTED_PARENT = createContextKey("@mark1russell7/otel-ts/context untrusted parent");

/*
 * The key of the owner of the registration on globalThis: the key that each start of otel-ts claims (claimContextRegistration()
 * of context-propagator.ts). The key is in each file, so this entry loads no file of the SDK.
 */
const OWNER = Symbol.for("@mark1russell7/otel-ts/context owner");

/**
 * The registry of the globals of `@opentelemetry/api` 1.x. Each copy of the API in a program uses this key, so the
 * registry also shows a registration of another copy. The API has no public read of it.
 */
const API_GLOBALS = Symbol.for("opentelemetry.js.api.1");

/** The globals that a start of the context registers */
const CONTEXT_GLOBALS = ["trace", "context", "propagation"] as const;

/** The owner that `contextOwner()` gives when a part outside otel-ts registered a global of the context */
export const OTHER_SDK = "another SDK";

/**
 * The part of the program that registered the context: the call of otel-ts that holds it (for example
 * "startNodeContext()"), `OTHER_SDK` when a part outside otel-ts registered the global tracer provider, context
 * manager or propagator, or undefined when nothing did. A runner starts the context only when this gives undefined.
 * Then it does not replace the context of the program, or the capture of a test.
 */
export function contextOwner(): string | undefined {
  const owner = (globalThis as { [OWNER]?: string })[OWNER];
  if (owner !== undefined) return owner;
  const registry = (globalThis as { [API_GLOBALS]?: Partial<Record<string, unknown>> })[API_GLOBALS];
  return CONTEXT_GLOBALS.some((name) => registry?.[name] !== undefined) ? OTHER_SDK : undefined;
}

/** How many distinct values a key has: "low" may become a metric attribute, "high" never does */
export type ContextKeyCardinality = "low" | "high";

/** Where a key may go: "internal" on internal calls (in the baggage), "none" never out of the process */
export type ContextKeyPropagation = "internal" | "none";

/** The rules of one context key */
export interface ContextKeySpec {
  readonly cardinality: ContextKeyCardinality;
  readonly propagate: ContextKeyPropagation;
  /** The longest value, in UTF-16 code units. Default: 256. */
  readonly maxLength?: number;
}

/** The rules of one key, with each default filled in */
export interface ContextKeyRule {
  readonly key: string;
  readonly cardinality: ContextKeyCardinality;
  readonly propagate: ContextKeyPropagation;
  readonly maxLength: number;
}

/** The values of a set of keys. An `undefined` or `null` value adds nothing. */
export type ContextValues<K extends string = string> = { readonly [P in K]?: string | null | undefined };

/** The keys that one call of `defineContextKeys` defined, with typed calls */
export interface ContextKeys<K extends string> {
  /** The rules of each key of this set */
  readonly rules: ReadonlyMap<K, ContextKeyRule>;
  /** `withContext`, with the key names of this set */
  with<T>(values: ContextValues<K>, fn: () => T): T;
  /** `contextValue`, with the key names of this set */
  get(key: K, from?: Context): string | undefined;
}

/** The default of `maxLength` */
export const DEFAULT_MAX_LENGTH = 256;

/*
 * The W3C baggage key is a token (RFC 7230): letters, digits and
 * !#$%&'*+-.^_`|~. A dot is the separator of the semantic conventions.
 */
const KEY_PATTERN = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;

/**
 * The rules of the common context keys: the ids that each program part shares. Each key has high cardinality, so
 * no metric gets it, and goes in the baggage of internal calls only (docs/CONTEXT-DESIGN.md, sections 3 and 4).
 *
 * - `enduser.id`: the person. The name is `ATTR_ENDUSER_ID` of the semantic conventions of OpenTelemetry.
 * - `session.id`: the session. The name is `ATTR_SESSION_ID` of the semantic conventions of OpenTelemetry.
 * - `request.id`: one call of a procedure.
 * - `record.id`: the record or the node that the signal is about.
 *
 * This entry depends on `@opentelemetry/api` only, so the names are text here. A test holds them equal to the
 * constants of `@opentelemetry/semantic-conventions/incubating`.
 */
export const COMMON_CONTEXT_KEY_SPECS = {
  "enduser.id": { cardinality: "high", propagate: "internal" },
  "session.id": { cardinality: "high", propagate: "internal" },
  "request.id": { cardinality: "high", propagate: "internal" },
  "record.id": { cardinality: "high", propagate: "internal" },
} as const satisfies Readonly<Record<string, ContextKeySpec>>;

/** A name of a common context key */
export type CommonContextKey = keyof typeof COMMON_CONTEXT_KEY_SPECS;

/*
 * The registry is on globalThis, so two copies of this package in one program
 * share their keys, as the copies of @opentelemetry/api share their globals.
 */
const REGISTRY = Symbol.for("@mark1russell7/otel-ts/context-keys");
type Registry = Map<string, ContextKeyRule>;
/** The registry that this copy added the common keys to */
let seeded: Registry | undefined;
function registry(): Registry {
  const holder = globalThis as { [REGISTRY]?: Registry };
  const known = (holder[REGISTRY] ??= new Map());
  // The common keys are always defined. The first read adds them, so an import of this entry changes no global.
  // A rule that an earlier copy of this package defined stays.
  if (seeded !== known) {
    for (const rule of COMMON_RULES) if (!known.has(rule.key)) known.set(rule.key, rule);
    seeded = known;
  }
  return known;
}

/** The context entry of the keys with `propagate: "none"` */
const LOCAL_VALUES = createContextKey("@mark1russell7/otel-ts/context local values");
/** The context entry of the internal mark */
const INTERNAL_CALL = createContextKey("@mark1russell7/otel-ts/context internal call");

function ruleOf(key: string, spec: ContextKeySpec): ContextKeyRule {
  if (!KEY_PATTERN.test(key)) throw new TypeError(`The context key "${key}" is not a W3C baggage key: use letters, digits and . _ -`);
  if (spec.cardinality !== "low" && spec.cardinality !== "high") throw new TypeError(`The context key "${key}" has no cardinality "low" or "high"`);
  if (spec.propagate !== "internal" && spec.propagate !== "none") throw new TypeError(`The context key "${key}" has no propagate "internal" or "none"`);
  const maxLength = spec.maxLength ?? DEFAULT_MAX_LENGTH;
  if (!Number.isInteger(maxLength) || maxLength < 1) throw new TypeError(`The maxLength of the context key "${key}" is not a positive integer`);
  return { key, cardinality: spec.cardinality, propagate: spec.propagate, maxLength };
}

function sameRule(a: ContextKeyRule, b: ContextKeyRule): boolean {
  return a.cardinality === b.cardinality && a.propagate === b.propagate && a.maxLength === b.maxLength;
}

/**
 * Define context keys, one time for each program part. A second definition of
 * a key with the same rules is accepted, so a library and an app can both
 * define `request.id`. A second definition with other rules is an error.
 */
export function defineContextKeys<K extends string>(specs: { readonly [P in K]: ContextKeySpec }): ContextKeys<K> {
  const rules = new Map<K, ContextKeyRule>();
  for (const key of Object.keys(specs) as K[]) rules.set(key, ruleOf(key, specs[key]));
  const known = registry();
  // Check all keys first, so a refused set registers no key
  for (const rule of rules.values()) {
    const earlier = known.get(rule.key);
    if (earlier && !sameRule(earlier, rule)) {
      throw new Error(`The context key "${rule.key}" is defined already with other rules (${describe(earlier)}), not ${describe(rule)}`);
    }
  }
  for (const rule of rules.values()) known.set(rule.key, rule);
  return keySet(rules);
}

/** The typed calls of a set of rules */
function keySet<K extends string>(rules: ReadonlyMap<K, ContextKeyRule>): ContextKeys<K> {
  return {
    rules,
    with: (values, fn) => withContext(values, fn),
    get: (key, from) => contextValue(key, from),
  };
}

/** The rules of the common keys, with each default filled in */
const COMMON_RULES: readonly ContextKeyRule[] = Object.entries(COMMON_CONTEXT_KEY_SPECS).map(([key, spec]) => ruleOf(key, spec));

/**
 * The common context keys, with typed calls. They are always defined: `withContext` takes them with no call of
 * `defineContextKeys`. The starts of otel-ts copy them to each span and each log record.
 */
export const COMMON_CONTEXT_KEYS: ContextKeys<CommonContextKey> = keySet(
  new Map(COMMON_RULES.map((rule) => [rule.key as CommonContextKey, rule])),
);

/**
 * Add the keys of a program part to a set of keys, for example to `COMMON_CONTEXT_KEYS`. A key of `specs` that the
 * set has already is an error, also with the same rules, so each name has one home. The keys of `specs` are defined
 * as `defineContextKeys` defines them.
 *
 * ```ts no-run
 * export const keys = extendContextKeys(COMMON_CONTEXT_KEYS, { "tenant.id": { cardinality: "low", propagate: "internal" } });
 * keys.with({ "enduser.id": user.id, "tenant.id": tenant.id }, () => handle(request));
 * ```
 */
export function extendContextKeys<K extends string, E extends string>(
  base: ContextKeys<K>,
  specs: { readonly [P in E]: ContextKeySpec },
): ContextKeys<K | E> {
  for (const key of Object.keys(specs)) {
    if (base.rules.has(key as K)) throw new Error(`The context key "${key}" is in the set already: give it one home, and remove it from the new keys`);
  }
  const added = defineContextKeys(specs);
  return keySet(new Map<K | E, ContextKeyRule>([...base.rules, ...added.rules]));
}

function describe(rule: ContextKeyRule): string {
  return `cardinality ${rule.cardinality}, propagate ${rule.propagate}, maxLength ${rule.maxLength}`;
}

function knownRule(key: string): ContextKeyRule {
  const rule = registry().get(key);
  if (!rule) throw new Error(`The context key "${key}" is not defined: call defineContextKeys first`);
  return rule;
}

/** The rules of a defined key, or undefined. The processors and the propagator read them. */
export function contextKeyRule(key: string): ContextKeyRule | undefined {
  return registry().get(key);
}

/** The rules of each defined key */
export function contextKeyRules(): readonly ContextKeyRule[] {
  return [...registry().values()];
}

/**
 * The attributes of the semantic conventions that are not context keys, but have one value for each client, request
 * or person: no metric point gets them (docs/CONTEXT-DESIGN.md, section 4). `url.path` stays on points.
 */
export const HIGH_CARDINALITY_ATTRIBUTES: readonly string[] = Object.freeze([
  "client.address",
  "client.port",
  "source.address",
  "source.port",
  "network.peer.address",
  "network.peer.port",
  "url.full",
  "url.query",
  "user_agent.original",
  "user.id",
  "user.name",
  "user.full_name",
  "user.email",
  "user.hash",
  "enduser.pseudo.id",
  "session.previous_id",
]);

const HIGH_CARDINALITY_SET: ReadonlySet<string> = new Set(HIGH_CARDINALITY_ATTRIBUTES);

/**
 * This function tells if no metric point can have the attribute `key`: a defined context key with
 * `cardinality: "high"`, or a name of `HIGH_CARDINALITY_ATTRIBUTES`. The views of the meter provider remove these keys.
 * A gate of a program reads the same rule (`highCardinalityKeysOf`).
 */
export function isHighCardinalityKey(key: string): boolean {
  return HIGH_CARDINALITY_SET.has(key) || registry().get(key)?.cardinality === "high";
}

/**
 * This function gives the keys of `attributes` that no metric point can have (`isHighCardinalityKey`), in their order.
 * A gate of a program calls it on each point that it reads, and expects an empty list.
 */
export function highCardinalityKeysOf(attributes: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(attributes).filter(isHighCardinalityKey);
}

/**
 * Run `fn` in a new context with these values, on top of the values of the
 * active context. The async storage keeps the context through `await`,
 * timers and callbacks. A key that is not defined, a value that is not a
 * string and a value longer than the `maxLength` of its key are errors.
 */
export function withContext<T>(values: ContextValues, fn: () => T): T {
  return context.with(contextWith(values), fn);
}

/** The active context (or `from`) with these values: `withContext` without the call */
export function contextWith(values: ContextValues, from: Context = context.active()): Context {
  let baggage = propagation.getBaggage(from) ?? propagation.createBaggage();
  let local: Map<string, string> | undefined;
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null) continue;
    const rule = knownRule(key);
    if (typeof value !== "string") throw new TypeError(`The value of the context key "${key}" is not a string`);
    if (value.length > rule.maxLength) throw new RangeError(`The value of the context key "${key}" has ${value.length} characters, more than its maxLength ${rule.maxLength}`);
    if (rule.propagate === "internal") {
      baggage = baggage.setEntry(key, { value });
    } else {
      local ??= new Map(localValues(from));
      local.set(key, value);
    }
  }
  let next = propagation.setBaggage(from, baggage);
  if (local) next = next.setValue(LOCAL_VALUES, local);
  return next;
}

function localValues(from: Context): ReadonlyMap<string, string> {
  return (from.getValue(LOCAL_VALUES) as ReadonlyMap<string, string> | undefined) ?? new Map();
}

/** The value of a defined key in the active context (or `from`), or undefined */
export function contextValue(key: string, from: Context = context.active()): string | undefined {
  const rule = knownRule(key);
  if (rule.propagate === "none") return localValues(from).get(key);
  return propagation.getBaggage(from)?.getEntry(key)?.value;
}

/**
 * The value of each defined key in the active context (or `from`). A baggage
 * entry of a key that is not defined is not in the result: an entry from
 * outside does not become an attribute.
 */
export function contextValues(from: Context = context.active()): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  const known = registry();
  for (const [key, entry] of propagation.getBaggage(from)?.getAllEntries() ?? []) {
    if (known.get(key)?.propagate === "internal") result[key] = entry.value;
  }
  for (const [key, value] of localValues(from)) result[key] = value;
  return result;
}

/**
 * Run `fn` with the internal mark: the propagator of otel-ts sends the baggage
 * only on a call that starts in such a context. `@procedures/client` sets the
 * mark around the send of each of its transports.
 */
export function withInternalCall<T>(fn: () => T): T {
  return context.with(context.active().setValue(INTERNAL_CALL, true), fn);
}

/** True when the active context (or `from`) has the internal mark */
export function isInternalCall(from: Context = context.active()): boolean {
  return from.getValue(INTERNAL_CALL) === true;
}

/** The headers of an incoming call as a record, as `node:http` gives them: a value can be a list. */
export type IncomingHeaderRecord = Readonly<Record<string, string | readonly string[] | undefined>>;

/** The headers of an incoming call: a record of `node:http`, or the `Headers` of a Fetch `Request`. */
export type IncomingHeaders = IncomingHeaderRecord | Headers;

/**
 * How much of the context of a caller a server keeps:
 * - "all": the trace and the baggage, for a caller that passed its check.
 * - "trace": the trace only, that is the span context of the caller (its trace id, span id, flags and trace state).
 *   Each other value that the propagator reads goes: the baggage, and each key of a propagator of the program.
 *   The sampler of the entry `/node` does not follow the sampled flag of such a caller: it decides with the ratio of
 *   the service. Thus an outside caller cannot force the sampling of its requests.
 * - "none": nothing. The call starts a new trace from the root context, for a public edge.
 *   The W3C trace context lets a server restart the trace of a caller that it does not trust.
 */
export type IncomingTrust = "all" | "trace" | "none";

/** The options of `incomingContext` */
export interface IncomingContextOptions {
  /** How much of the context of the caller stays. Default: "trace", the safe value. */
  readonly trust?: IncomingTrust;
}

/** This getter reads a record of headers. `node:http` gives each name in lower case, and another record can use any case. */
const recordGetter: TextMapGetter<IncomingHeaderRecord> = {
  keys: (headers) => Object.keys(headers),
  get: (headers, key) => {
    const name = key.toLowerCase();
    const found = Object.hasOwn(headers, name) ? name : Object.keys(headers).find((other) => other.toLowerCase() === name);
    return found === undefined ? undefined : (headers[found] as string | string[] | undefined);
  },
};

/** This getter reads the `Headers` of Fetch. Its names do not have a case. */
const fetchGetter: TextMapGetter<Headers> = {
  keys: (headers) => [...headers.keys()],
  get: (headers, key) => headers.get(key) ?? undefined,
};

const isFetchHeaders = (headers: IncomingHeaders): headers is Headers => typeof (headers as Headers).get === "function";

/**
 * The context of an incoming call, for its handler (docs/CONTEXT-DESIGN.md, section 5). The propagator that
 * the program registers reads the trace context and the baggage from the headers. The read starts from the
 * root context, thus the call gets no value of the context that runs the server. The option `trust` tells
 * how much of the context of the caller stays: "all", "trace" (the default) or "none". With "trace", the result
 * holds only the span context that the propagator read. A propagator of the program that reads the baggage
 * header, or another header, into a key of its own thus gives that key to a trusted call only. Without a
 * registered propagator, the result is the root context.
 */
export function incomingContext(headers: IncomingHeaders, options: IncomingContextOptions = {}): Context {
  const trust = options.trust ?? "trace";
  if (trust !== "all" && trust !== "trace" && trust !== "none") {
    throw new TypeError(`The trust "${String(trust)}" is not "all", "trace" or "none"`);
  }
  if (trust === "none") return ROOT_CONTEXT;
  const read = isFetchHeaders(headers)
    ? propagation.extract(ROOT_CONTEXT, headers, fetchGetter)
    : propagation.extract(ROOT_CONTEXT, headers, recordGetter);
  if (trust === "all") return read;
  // Only the span context stays. Before, only the W3C baggage went, and each other key of the propagator stayed.
  const span = trace.getSpanContext(read);
  return span === undefined ? ROOT_CONTEXT : trace.setSpanContext(ROOT_CONTEXT, span).setValue(UNTRUSTED_PARENT, span);
}
