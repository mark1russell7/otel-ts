/**
 * One good request for each route of the lists of `../src/routes.ts`, as data. The telemetry test and the fault test of the
 * routes use the same requests. Each of the two tests fails for a route with no case.
 */

const MINUTE = 60_000;

/** One request of a route. `store` is false for an answer that comes with no read of the store. */
export interface RouteCase {
  readonly path: string;
  readonly body?: unknown;
  readonly store?: false;
  /** The status of the answer. The default is 200. */
  readonly status?: number;
}

/** This function gives the case of each route, for a sink with the clock at `now`. The records of the last hour are in each window. */
export const routeCases = (now: number): Readonly<Record<string, RouteCase>> => {
  const WINDOW = `since=${String(now - 60 * MINUTE)}&until=${String(now)}`;
  const SECONDS = `start=${String(now / 1000 - 3600)}&end=${String(now / 1000)}&step=60`;
  const NANOS = `start=${String(now - 60 * MINUTE)}000000&end=${String(now)}000000`;
  const TRACE = "0".repeat(31) + "1";

  return {
    "GET /api/slowest": { path: `/api/slowest?${WINDOW}` },
    "GET /api/errors": { path: `/api/errors?${WINDOW}` },
    "GET /api/services": { path: `/api/services?${WINDOW}` },
    "GET /api/trace": { path: `/api/trace?id=${TRACE}` },
    "GET /api/trace/stitched": { path: `/api/trace/stitched?id=${TRACE}` },
    "GET /api/events": { path: `/api/events?${WINDOW}&name=deploy.*` },
    "GET /api/points": { path: `/api/points?${WINDOW}&name=http.*` },
    "GET /api/stats": { path: "/api/stats" },
    "GET /api/metrics": { path: "/api/metrics" },
    "GET /api/slo": { path: "/api/slo", store: false },
    "GET /api/alerts": { path: "/api/alerts" },
    "GET /api/logs": { path: `/api/logs?${WINDOW}` },
    "GET /api/links": { path: "/api/links", store: false },
    "GET /api/traces": { path: `/api/traces?${WINDOW}` },
    "GET /api/logs/page": { path: `/api/logs/page?${WINDOW}` },
    "GET /api/traces/page": { path: `/api/traces/page?${WINDOW}` },
    "GET /api/names": { path: `/api/names?${WINDOW}&of=spans` },
    "GET /api/logql": { path: `/api/logql?${WINDOW}&query=${encodeURIComponent('{service="api"}')}` },
    "GET /api/promql": { path: `/api/promql?${WINDOW}&query=up` },
    "GET /api/exemplars": { path: `/api/exemplars?${WINDOW}&query=up` },
    "GET /api/traceql": { path: `/api/traceql?${WINDOW}&query=${encodeURIComponent("{}")}` },
    "GET /api/coverage": { path: `/api/coverage?${WINDOW}` },
    "GET /api/coverage/floors": { path: "/api/coverage/floors", store: false },
    "GET /api/cardinality": { path: `/api/cardinality?${WINDOW}` },
    "GET /api/trace-shape": { path: `/api/trace-shape?${WINDOW}` },
    "GET /api/trace-shape/ratchet": { path: "/api/trace-shape/ratchet" },
    "GET /api/service-graph": { path: `/api/service-graph?${WINDOW}` },
    "GET /api/trace-shape/retired": { path: "/api/trace-shape/retired" },
    "GET /api/profiles": { path: `/api/profiles?${WINDOW}` },
    "GET /api/flame": { path: `/api/flame?${WINDOW}` },
    "GET /api/flame/spans": { path: `/api/flame/spans?${WINDOW}&name=work` },
    "GET /api/health": { path: "/api/health", store: false },
    "GET /api/chart-events": { path: `/api/chart-events?${WINDOW}` },
    "GET /loki/api/v1/query_range": { path: `/loki/api/v1/query_range?${NANOS}&query=${encodeURIComponent('{service="api"}')}` },
    "GET /loki/api/v1/query": { path: `/loki/api/v1/query?time=${String(now)}000000&query=${encodeURIComponent('count_over_time({service="api"}[5m])')}` },
    "GET /loki/api/v1/labels": { path: `/loki/api/v1/labels?${NANOS}` },
    "GET /loki/api/v1/label/{name}/values": { path: `/loki/api/v1/label/service/values?${NANOS}` },
    "GET /api/v1/query": { path: `/api/v1/query?time=${String(now / 1000)}&query=up` },
    "POST /api/v1/query": { path: `/api/v1/query?time=${String(now / 1000)}&query=up` },
    "GET /api/v1/query_range": { path: `/api/v1/query_range?${SECONDS}&query=up` },
    "POST /api/v1/query_range": { path: `/api/v1/query_range?${SECONDS}&query=up` },
    "GET /api/v1/labels": { path: `/api/v1/labels?${SECONDS}` },
    "POST /api/v1/labels": { path: `/api/v1/labels?${SECONDS}` },
    "GET /api/v1/label/{name}/values": { path: `/api/v1/label/service/values?${SECONDS}` },
    "GET /api/v1/series": { path: `/api/v1/series?${SECONDS}&match[]=up` },
    "POST /api/v1/series": { path: `/api/v1/series?${SECONDS}&match[]=up` },
    "GET /api/v1/metadata": { path: "/api/v1/metadata", store: false },
    "GET /api/v1/query_exemplars": { path: `/api/v1/query_exemplars?${SECONDS}&query=up` },
    "POST /api/v1/query_exemplars": { path: `/api/v1/query_exemplars?${SECONDS}&query=up` },
    "GET /api/v1/status/buildinfo": { path: "/api/v1/status/buildinfo", store: false },
    "GET /api/echo": { path: "/api/echo", store: false },
    "GET /api/status/buildinfo": { path: "/api/status/buildinfo", store: false },
    "GET /api/traces/{id}": { path: `/api/traces/${TRACE}` },
    "GET /api/v2/traces/{id}": { path: `/api/v2/traces/${TRACE}` },
    "GET /api/search": { path: `/api/search?${SECONDS}&q=${encodeURIComponent("{}")}` },
    "GET /api/search/tags": { path: `/api/search/tags?${SECONDS}` },
    "GET /api/v2/search/tags": { path: `/api/v2/search/tags?${SECONDS}` },
    "GET /api/search/tag/{name}/values": { path: `/api/search/tag/service.name/values?${SECONDS}` },
    "GET /api/v2/search/tag/{name}/values": { path: `/api/v2/search/tag/resource.service.name/values?${SECONDS}` },
    "GET /api/annotations": { path: `/api/annotations?from=${String(now - 60 * MINUTE)}&to=${String(now)}` },
    "POST /api/annotations": { path: "/api/annotations", body: { time: now, text: "a note" } },
    "PUT /api/annotations/{id}": { path: "/api/annotations/1", body: { time: now, text: "a new note" } },
    "PATCH /api/annotations/{id}": { path: "/api/annotations/1", body: { text: "a changed note" } },
    "DELETE /api/annotations/{id}": { path: "/api/annotations/1" },
    "POST /api/alerts/silences": { path: "/api/alerts/silences", body: { matchers: [{ label: "service", op: "=", value: "api" }], endsMs: now + MINUTE, comment: "a test" } },
    // The id of a silence that is not in the store: the route reads the store and answers 404
    "DELETE /api/alerts/silences/{id}": { path: "/api/alerts/silences/999", status: 404 },
    "POST /api/trace-shape/retired": { path: "/api/trace-shape/retired", body: { service: "old", reason: "it ended" } },
  };
};
