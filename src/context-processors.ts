/**
 * The processors of the context keys (docs/CONTEXT-DESIGN.md, section 4).
 *
 * - Each span and each log record gets the value of each defined context key
 *   of its context, as an attribute (context-attributes.ts).
 * - Each metric point gets the value of each context key with `cardinality: "low"`, and the `service.version` of its
 *   resource. It gets no attribute of a key with `cardinality: "high"`: one time series for each user id would fill
 *   the store.
 *
 * The `session.id` processors (session-processors.ts) are a case of the same
 * two processors. Of the SDK packages, this file loads only sdk-metrics, which
 * each entry that uses it loads already.
 */
import { context, type Attributes, type Context } from "@opentelemetry/api";
import type { Resource } from "@opentelemetry/resources";
import type { LogRecordProcessor } from "@opentelemetry/sdk-logs";
import {
  AggregationType,
  InstrumentType,
  type AggregationSelector,
  type IAttributesProcessor,
  type ViewOptions,
} from "@opentelemetry/sdk-metrics";
import { contextKeyRule, contextValues } from "./context.js";
import type { ContextAttributesReader } from "./context-attributes.js";

export {
  createAttributesSpanProcessor,
  createContextSpanProcessor,
  isContextSpanProcessor,
  type ContextAttributesReader,
} from "./context-attributes.js";

/** Sets the attributes of `read` on each log record as it is emitted. An attribute that the caller set is kept. */
export function createAttributesLogRecordProcessor(read: ContextAttributesReader): LogRecordProcessor {
  return {
    onEmit(logRecord, from) {
      for (const [key, value] of Object.entries(read(from ?? context.active()))) {
        if (logRecord.attributes[key] === undefined) logRecord.setAttribute(key, value);
      }
    },
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  };
}

/** Sets the value of each defined context key on each log record */
export function createContextLogRecordProcessor(): LogRecordProcessor {
  return createAttributesLogRecordProcessor(contextValues);
}

/** The attributes that are not context keys, and that have one value for each client: no metric gets them */
const CLIENT_ATTRIBUTES: ReadonlySet<string> = new Set(["client.address"]);

const SERVICE_VERSION = "service.version";

const isHighCardinality = (key: string): boolean => CLIENT_ATTRIBUTES.has(key) || contextKeyRule(key)?.cardinality === "high";

/** The options of the attributes of the metric points */
export interface MetricAttributeOptions {
  /** The value of `service.version` on each point (`serviceVersionOf`). Default: none. */
  readonly serviceVersion?: string | undefined;
  /** Copy the context keys of low cardinality to each point. Default: true. The keys of high cardinality always go. */
  readonly contextAttributes?: boolean | undefined;
}

/**
 * Sets the attributes of each measurement:
 *
 * - It removes each defined key with `cardinality: "high"`, and `client.address`.
 * - It adds the value of each context key with `cardinality: "low"`, from the context of the measurement. An
 *   observable instrument has no context, so it gets none.
 * - It adds `service.version`.
 *
 * An attribute that the caller set is kept. It reads the rules at each measurement, so a key defined after the start
 * of the meter provider has its rule too.
 */
export function createContextAttributesProcessor(options: MetricAttributeOptions = {}): IAttributesProcessor {
  const { serviceVersion, contextAttributes = true } = options;
  return {
    process(incoming: Attributes, from?: Context): Attributes {
      let result: Attributes | undefined;
      for (const key of Object.keys(incoming)) {
        if (!isHighCardinality(key)) continue;
        result ??= { ...incoming };
        delete result[key];
      }
      if (contextAttributes && from !== undefined) {
        for (const [key, value] of Object.entries(contextValues(from))) {
          if (incoming[key] !== undefined || isHighCardinality(key)) continue;
          (result ??= { ...incoming })[key] = value;
        }
      }
      if (serviceVersion !== undefined && incoming[SERVICE_VERSION] === undefined) {
        (result ??= { ...incoming })[SERVICE_VERSION] = serviceVersion;
      }
      return result ?? incoming;
    },
  };
}

/**
 * The `service.version` of a resource, or undefined when it has none. It reads the raw attributes, because a read of
 * `attributes` gives a warning while a detector is not done. The first value of a key wins, as in the resource.
 */
export function serviceVersionOf(resource: Resource): string | undefined {
  const version = resource.getRawAttributes().find(([key, value]) => key === SERVICE_VERSION && value != null)?.[1];
  return typeof version === "string" && version !== "" ? version : undefined;
}

/** The default aggregation of each instrument type, as the SDK's default reader */
export const defaultAggregation: AggregationSelector = () => ({ type: AggregationType.DEFAULT });

/**
 * The views that set the attributes of each metric point (`createContextAttributesProcessor`): one view for each
 * instrument type, so each instrument matches one view.
 *
 * The aggregation of a view replaces the aggregation preference of each
 * reader (sdk-metrics, `MeterSharedState`). So the views take the aggregation
 * of each instrument type from `aggregation`: give the preference that the
 * reader would have, for example base-2 exponential histograms.
 *
 * Give these as the only views of the meter provider: a second view that
 * matches an instrument makes a second stream of it.
 */
export function contextMetricViews(aggregation: AggregationSelector = defaultAggregation, options: MetricAttributeOptions = {}): ViewOptions[] {
  const processor = createContextAttributesProcessor(options);
  return Object.values(InstrumentType).map((instrumentType) => ({
    instrumentType,
    attributesProcessors: [processor],
    aggregation: aggregation(instrumentType),
  }));
}
