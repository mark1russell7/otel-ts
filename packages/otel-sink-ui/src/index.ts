/**
 * The model of the otel-sink views, with no React. It has the query function type, the time ranges and the severity
 * levels. It also has the decoders of the answers and the sample data. The views are in the entry `./mount`, and the
 * browser bundle in the entry `./bundle`.
 */
export * from "./model.ts";
export { sampleLogs, sampleQuery, sampleServices } from "./sample.ts";
