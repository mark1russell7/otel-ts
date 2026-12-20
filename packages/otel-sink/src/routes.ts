/**
 * The routes of the queries. Each one is idempotent.
 * This module has no imports, so a build tool can read the list without the store and the server.
 * For example, the Vite config of the site counts the routes for its measures.
 */
export const QUERY_ROUTES = [
  "GET /api/slowest",
  "GET /api/errors",
  "GET /api/services",
  "GET /api/trace",
  "GET /api/events",
  "GET /api/points",
  "GET /api/stats",
  "GET /api/metrics",
  "GET /api/slo",
  "GET /api/logs",
  "GET /api/links",
  "GET /api/traces",
  "GET /api/logs/page",
  "GET /api/traces/page",
  "GET /api/names",
  "GET /api/logql",
  "GET /api/promql",
  "GET /api/traceql",
  "GET /api/coverage",
  "GET /api/trace-shape",
  "GET /api/trace-shape/ratchet",
  "GET /api/profiles",
  "GET /api/flame",
  "GET /api/health",
] as const;
