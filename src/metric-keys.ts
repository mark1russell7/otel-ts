/**
 * The entry `@mark1russell7/otel-ts/metric-keys`: the one rule of the attributes that no metric point can have
 * (docs/CONTEXT-DESIGN.md, section 4).
 *
 * The views of the meter provider use this rule, and a gate of a program reads it. The entry depends on
 * `@opentelemetry/api` only. The entry `/context` does not load it. Thus a service with `/node/context` and no metrics
 * pays nothing for the list.
 *
 * @packageDocumentation
 */
import { contextKeyRule } from "./context-keys.js";

/**
 * The attributes of the semantic conventions that are not context keys, but have one value for each client, request
 * or person: no metric point gets them (docs/CONTEXT-DESIGN.md, section 4). `url.path` stays on points.
 *
 * The last three names are ids of otel-ts: the names that `request.id` and `record.id` get in a later version, and the
 * id of an error record.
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
  "otel_ts.request.id",
  "otel_ts.record.id",
  "otel_ts.error.record.id",
]);

const HIGH_CARDINALITY_SET: ReadonlySet<string> = new Set(HIGH_CARDINALITY_ATTRIBUTES);

/**
 * This function tells if no metric point can have the attribute `key`: a defined context key with
 * `cardinality: "high"`, or a name of `HIGH_CARDINALITY_ATTRIBUTES`. The views of the meter provider remove these keys.
 * A gate of a program reads the same rule (`highCardinalityKeysOf`).
 */
export function isHighCardinalityKey(key: string): boolean {
  return HIGH_CARDINALITY_SET.has(key) || contextKeyRule(key)?.cardinality === "high";
}

/**
 * This function gives the keys of `attributes` that no metric point can have (`isHighCardinalityKey`), in their order.
 * A gate of a program calls it on each point that it reads, and expects an empty list.
 */
export function highCardinalityKeysOf(attributes: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(attributes).filter(isHighCardinalityKey);
}
