/**
 * The instruments of the render of a catalog view. The rule `metric-plan` of the conventions compares each instrument
 * with the metric table of the README. It cannot parse JSX, so this module has none.
 */
import { SINK_RENDER_METRICS, type SinkCounter, type SinkHistogram, type SinkMeter } from "./telemetry.ts";

/** The instruments of the render of a view. A host with no meter gives none. */
export interface RenderInstruments {
  readonly renders: SinkCounter | undefined;
  readonly duration: SinkHistogram | undefined;
}

/** This function makes the instruments of the render of a view on the meter of the host. */
export const renderInstruments = (meter: SinkMeter | undefined): RenderInstruments => ({
  renders: meter?.createCounter(SINK_RENDER_METRICS.renders, { unit: "{render}", description: "The renders of a view of the telemetry sink." }),
  duration: meter?.createHistogram(SINK_RENDER_METRICS.duration, { unit: "s", description: "The time of one render of a view of the telemetry sink." }),
});
