/**
 * The rule of the option `dropGoneGauges`: which temporality a reader asks for an instrument. The entries
 * `/node/export` and `/pull` use it.
 */
import { AggregationTemporality, InstrumentType } from "@opentelemetry/sdk-metrics";

/**
 * This function gives the temporality of the instrument `type` for a reader that drops the gauges of gone things.
 * `chosen` is the temporality that the reader has without the option.
 *
 * With the cumulative temporality, the SDK merges each read of an observable gauge into the reads before it. Thus a set
 * of attributes that the last read did not give stays in each collection. With the delta temporality, a collection has
 * only the sets of its own reads. A gauge has no sum, so its value is the same with the two temporalities, and OTLP has
 * no field for the temporality of a gauge.
 *
 * The other instruments keep `chosen`. A delta of a counter is a change, and not a total. A program records a
 * synchronous gauge only when its value changes, so a delta export of it loses a value that is current.
 */
export const dropGone = (type: InstrumentType, chosen: AggregationTemporality): AggregationTemporality =>
  type === InstrumentType.OBSERVABLE_GAUGE ? AggregationTemporality.DELTA : chosen;
