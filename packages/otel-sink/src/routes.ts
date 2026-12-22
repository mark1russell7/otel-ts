/**
 * The routes of the queries. Each one is idempotent. After them: the routes that write what a person decides.
 * This module has no imports, so a build tool can read the list without the store and the server.
 * For example, the Vite config of the site counts the routes for its measures.
 */
export const QUERY_ROUTES = [
  "GET /api/slowest",
  "GET /api/errors",
  "GET /api/services",
  "GET /api/trace",
  "GET /api/trace/stitched",
  "GET /api/events",
  "GET /api/points",
  "GET /api/stats",
  "GET /api/metrics",
  "GET /api/slo",
  "GET /api/alerts",
  "GET /api/logs",
  "GET /api/links",
  "GET /api/traces",
  "GET /api/logs/page",
  "GET /api/traces/page",
  "GET /api/names",
  "GET /api/logql",
  "GET /api/promql",
  "GET /api/exemplars",
  "GET /api/traceql",
  "GET /api/coverage",
  "GET /api/coverage/floors",
  "GET /api/cardinality",
  "GET /api/trace-shape",
  "GET /api/trace-shape/ratchet",
  "GET /api/service-graph",
  "GET /api/trace-shape/retired",
  "GET /api/profiles",
  "GET /api/flame",
  "GET /api/flame/spans",
  "GET /api/health",
  "GET /api/chart-events",
] as const;

/**
 * The routes of the query APIs of Loki, Prometheus and Tempo (`./grafana.ts`). Each one is idempotent. A `{…}` part of
 * a path is one segment, for example a label name or a trace id. With these routes, a Grafana server reads the sink.
 */
export const GRAFANA_ROUTES = [
  "GET /loki/api/v1/query_range",
  "GET /loki/api/v1/query",
  "GET /loki/api/v1/labels",
  "GET /loki/api/v1/label/{name}/values",
  "GET /api/v1/query",
  "POST /api/v1/query",
  "GET /api/v1/query_range",
  "POST /api/v1/query_range",
  "GET /api/v1/labels",
  "POST /api/v1/labels",
  "GET /api/v1/label/{name}/values",
  "GET /api/v1/series",
  "POST /api/v1/series",
  "GET /api/v1/metadata",
  "GET /api/v1/query_exemplars",
  "POST /api/v1/query_exemplars",
  "GET /api/v1/status/buildinfo",
  "GET /api/echo",
  "GET /api/status/buildinfo",
  "GET /api/traces/{id}",
  "GET /api/v2/traces/{id}",
  "GET /api/search",
  "GET /api/search/tags",
  "GET /api/v2/search/tags",
  "GET /api/search/tag/{name}/values",
  "GET /api/v2/search/tag/{name}/values",
] as const;

/**
 * The routes of the annotations API of Grafana (`./annotations.ts`): the read of the events of the charts, and the add,
 * the change and the delete of a note. A `{id}` part of a path is the id of a note. With the read, a Grafana server
 * (for example with a JSON data source) and each other client of that API read the events of the sink.
 */
export const ANNOTATION_ROUTES = [
  "GET /api/annotations",
  "POST /api/annotations",
  "PUT /api/annotations/{id}",
  "PATCH /api/annotations/{id}",
  "DELETE /api/annotations/{id}",
] as const;

/**
 * The routes that add and end a silence of the alert engine at run time (`./silences.ts`). A `{id}` part of a path is
 * the id of a silence. The answer of `GET /api/alerts` has the silences.
 */
export const SILENCE_ROUTES = ["POST /api/alerts/silences", "DELETE /api/alerts/silences/{id}"] as const;
/** The routes that write a decision of a person. No one is idempotent: each call has its own time. */
export const WRITE_ROUTES = ["POST /api/trace-shape/retired"] as const;
