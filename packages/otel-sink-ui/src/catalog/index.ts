/**
 * The catalog components of the views of the telemetry sink: the records, the props and the telemetry names, as data and
 * pure functions. This entry has no import of React or of the Grafana packages. A page that lists the components loads
 * only this entry. The live views are in the entry `./catalog/mount`, which the record of each view names.
 */
export { SINK_ALERTS_RECORD, SINK_LOGS_RECORD, SINK_METRICS_RECORD, SINK_PROFILES_RECORD, SINK_RECORD_OF, SINK_RECORDS, SINK_TRACES_RECORD, type SinkRecord } from "./records.ts";
export {
  labelOf,
  SINK_LABELS,
  SINK_PROP_NAMES,
  SINK_VIEWS,
  startOf,
  type SinkAlertsProps,
  type SinkCommonProps,
  type SinkLogsProps,
  type SinkMetricsProps,
  type SinkProfilesProps,
  type SinkPropProblem,
  type SinkPropsOf,
  type SinkStart,
  type SinkTracesProps,
} from "./props.ts";
export { dataText, TEXT_LINE, TEXT_ROUTES, TEXT_ROWS, unreadableRows } from "./text.ts";
export * from "./telemetry.ts";
export { TAB_IDS, type TabId } from "../model.ts";
