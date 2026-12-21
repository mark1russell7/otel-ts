/**
 * The planned ids of a junction root (docs/CONTEXT-DESIGN.md, section 10). This module is internal: the entries
 * `/spans`, `/node`, `/node/context` and the browser entries take it. It imports nothing, so `/node/context` stays
 * light.
 *
 * @packageDocumentation
 */

/** The ids that the next span start takes, as an id generator reads them */
export interface PlannedIds {
  traceId?: string | undefined;
  spanId?: string | undefined;
}

/**
 * The global slot of the planned ids. A symbol of the registry gives the same slot to each copy of otel-ts. A span
 * start is synchronous, so the slot is full only during one call of `startSpan`.
 */
const PLAN_SLOT = Symbol.for("@mark1russell7/otel-ts/spans planned ids");

/** The slot of the planned ids on the global object */
const planSlot = globalThis as { [PLAN_SLOT]?: PlannedIds | undefined };

/** The id generator of an SDK, as `@opentelemetry/sdk-trace` declares it */
export interface SpanIdGenerator {
  generateTraceId(): string;
  generateSpanId(): string;
}

/** This function gives `bytes` random bytes as lower-case hex, never all zeros */
export function randomHex(bytes: number): string {
  const values = new Uint8Array(bytes);
  do crypto.getRandomValues(values);
  while (values.every((value) => value === 0));
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

/** The default base of `plannedIdGenerator`: random ids from Web Crypto */
const RANDOM_IDS: SpanIdGenerator = { generateTraceId: () => randomHex(16), generateSpanId: () => randomHex(8) };

/**
 * This function gives an id generator for a tracer provider. It gives the planned ids of a junction root to the span
 * start of `continueJunction()`, and the ids of `base` to each other span. Each planned id goes to one span start only.
 * The registrations of otel-ts (`init()`, `/node` and `/node/context`) install it. A program that makes its own tracer
 * provider gives it as the option `idGenerator`. With another id generator, a junction root gets new ids, and only its
 * back link joins the two traces.
 */
export function plannedIdGenerator(base: SpanIdGenerator = RANDOM_IDS): SpanIdGenerator {
  return {
    generateTraceId() {
      const plan = planSlot[PLAN_SLOT];
      const planned = plan?.traceId;
      if (plan && planned !== undefined) {
        plan.traceId = undefined;
        return planned;
      }
      return base.generateTraceId();
    },
    generateSpanId() {
      const plan = planSlot[PLAN_SLOT];
      const planned = plan?.spanId;
      if (plan && planned !== undefined) {
        plan.spanId = undefined;
        return planned;
      }
      return base.generateSpanId();
    },
  };
}

/** This function runs `start` with `ids` in the global slot, and empties the slot after it */
export function withPlannedIds<T>(ids: PlannedIds, start: () => T): T {
  const previous = planSlot[PLAN_SLOT];
  planSlot[PLAN_SLOT] = { ...ids };
  try {
    return start();
  } finally {
    planSlot[PLAN_SLOT] = previous;
  }
}
