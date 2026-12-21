/**
 * A Grafana file of the tests: a dashboard as Grafana 11 exports it for an other instance, with a library panel, rows,
 * variables and panels that do not import.
 */
/** A dashboard as Grafana 11 exports it for an other instance */
export const GRAFANA_FILE: Record<string, unknown> & { readonly panels: readonly Record<string, unknown>[] } = {
  __inputs: [{ name: "DS_PROMETHEUS", label: "Prometheus", type: "datasource", pluginId: "prometheus" }],
  __elements: {
    "lib-errors": {
      name: "Errors of each service",
      uid: "lib-errors",
      kind: 1,
      model: {
        type: "stat",
        title: "Errors",
        datasource: { type: "prometheus", uid: "${DS_PROMETHEUS}" },
        targets: [{ refId: "A", expr: 'sum(rate(http_server_errors_total{service="$service"}[5m]))' }],
        fieldConfig: { defaults: { unit: "reqps", thresholds: { mode: "absolute", steps: [{ color: "green", value: null }, { color: "red", value: 1 }] } }, overrides: [] },
        options: { reduceOptions: { calcs: ["mean"], fields: "", values: false }, graphMode: "none" },
      },
    },
  },
  uid: "node-runtime",
  title: "Node.js runtime",
  tags: ["nodejs", "runtime"],
  schemaVersion: 39,
  refresh: "30s",
  time: { from: "now-6h", to: "now" },
  templating: {
    list: [
      { name: "service", type: "custom", current: { text: "checkout", value: "checkout" }, query: "checkout,cart" },
      { name: "ds", type: "datasource", query: "prometheus" },
    ],
  },
  annotations: { list: [{ builtIn: 1, name: "Annotations & Alerts" }] },
  panels: [
    {
      id: 1,
      type: "timeseries",
      title: "Event loop delay",
      description: "The largest delay",
      gridPos: { x: 0, y: 0, w: 12, h: 8 },
      datasource: { type: "prometheus", uid: "${DS_PROMETHEUS}" },
      targets: [{ refId: "A", expr: 'max by (service) (nodejs_eventloop_delay_max{service="${service}"})' }],
      fieldConfig: { defaults: { unit: "s", custom: { fillOpacity: 10 } }, overrides: [] },
      options: { legend: { showLegend: true } },
    },
    {
      id: 2,
      type: "gauge",
      title: "Utilization",
      gridPos: { x: 12, y: 0, w: 6, h: 8 },
      datasource: { type: "prometheus", uid: "${DS_PROMETHEUS}" },
      targets: [{ refId: "A", expr: "avg(nodejs_eventloop_utilization)" }],
      fieldConfig: {
        defaults: {
          unit: "percentunit",
          min: 0,
          max: 1,
          thresholds: { mode: "absolute", steps: [{ color: "green", value: null }, { color: "orange", value: 0.4 }, { color: "red", value: 0.6 }] },
        },
        overrides: [],
      },
      options: { reduceOptions: { calcs: ["lastNotNull"], fields: "", values: false } },
    },
    { id: 3, gridPos: { x: 18, y: 0, w: 6, h: 8 }, libraryPanel: { uid: "lib-errors", name: "Errors of each service" } },
    { id: 4, type: "row", title: "Logs", gridPos: { x: 0, y: 8, w: 24, h: 1 }, collapsed: false, panels: [] },
    {
      id: 5,
      type: "logs",
      title: "Errors",
      gridPos: { x: 0, y: 9, w: 24, h: 8 },
      datasource: { type: "loki", uid: "${DS_LOKI}" },
      targets: [{ refId: "A", expr: '{service="$service"} |= "error"', maxLines: 50 }],
      options: { wrapLogMessage: true, showTime: true },
    },
    {
      id: 6,
      type: "row",
      title: "More",
      gridPos: { x: 0, y: 17, w: 24, h: 1 },
      collapsed: true,
      panels: [
        {
          id: 7,
          type: "graph",
          title: "Old graph",
          gridPos: { x: 0, y: 18, w: 12, h: 8 },
          datasource: "Prometheus",
          targets: [{ refId: "A", expr: "rate(http_requests_total[$__rate_interval])" }, { refId: "B", expr: "up" }],
        },
        { id: 8, type: "news", title: "News", gridPos: { x: 12, y: 18, w: 12, h: 8 } },
      ],
    },
  ],
};
