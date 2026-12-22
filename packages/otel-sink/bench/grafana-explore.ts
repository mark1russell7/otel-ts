/**
 * The check of the Grafana APIs with a real Grafana server. CI starts the sink and a Grafana server in Docker with the
 * data sources of `test/grafana/provisioning`. Then it starts this file:
 *
 *   node bench/grafana-explore.ts [sink URL] [Grafana URL]
 *
 * The check sends one log record, one metric point and one trace to the sink. Then it asks Grafana for the health of
 * each data source, and for the log, the series and the trace through the query API of Grafana (`POST /api/ds/query`).
 * The process exits with 1 when Grafana does not give one of them.
 */
import { createPrinter } from "@mark1russell7/text/print";

const printer = createPrinter({ out: process.stdout, err: process.stderr });
const sink = process.argv[2] ?? "http://127.0.0.1:4318";
const grafana = process.argv[3] ?? "http://127.0.0.1:3000";

const nowMs = Date.now();
const nanos = (ms: number): string => (BigInt(Math.floor(ms)) * 1_000_000n).toString();
const TRACE = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
const SPAN = "00f067aa0ba902b7";
const SERVICE = { key: "service.name", value: { stringValue: "grafana-check" } };
const LINE = `grafana check line ${TRACE}`;
const SPAN_NAME = "GET /grafana-check";

/** The exports of the check: one trace, one log record and one sum with the value 5 */
const EXPORTS: readonly (readonly [string, unknown])[] = [
  [
    "/v1/traces",
    {
      resourceSpans: [
        {
          resource: { attributes: [SERVICE] },
          scopeSpans: [{ spans: [{ traceId: TRACE, spanId: SPAN, name: SPAN_NAME, kind: 2, startTimeUnixNano: nanos(nowMs - 10_000), endTimeUnixNano: nanos(nowMs - 9_900) }] }],
        },
      ],
    },
  ],
  [
    "/v1/logs",
    {
      resourceLogs: [
        { resource: { attributes: [SERVICE] }, scopeLogs: [{ logRecords: [{ timeUnixNano: nanos(nowMs - 10_000), severityNumber: 9, body: { stringValue: LINE }, traceId: TRACE, spanId: SPAN }] }] },
      ],
    },
  ],
  [
    "/v1/metrics",
    {
      resourceMetrics: [
        {
          resource: { attributes: [SERVICE] },
          scopeMetrics: [{ metrics: [{ name: "grafana.check.requests", sum: { dataPoints: [{ timeUnixNano: nanos(nowMs - 10_000), asInt: "5" }] } }] }],
        },
      ],
    },
  ],
];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** This function waits until a URL answers 200, for at most `seconds`. */
const waitFor = async (url: string, seconds: number): Promise<void> => {
  for (let i = 0; i < seconds; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // The server does not listen yet.
    }
    await sleep(1000);
  }
  throw new Error(`${url} did not answer in ${String(seconds)} s`);
};

let failures = 0;
const check = (ok: boolean, name: string, detail: string): void => {
  printer.status(ok ? "ok" : "fail", ok ? name : `${name}: ${detail}`);
  if (!ok) failures++;
};

/** This function runs one query through Grafana and gives the text of its answer. */
const dsQuery = async (query: Record<string, unknown>): Promise<{ status: number; text: string }> => {
  const response = await fetch(`${grafana}/api/ds/query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ from: String(nowMs - 15 * 60_000), to: String(nowMs + 60_000), queries: [{ refId: "A", ...query }] }),
  });
  return { status: response.status, text: await response.text() };
};

await waitFor(`${sink}/api/health`, 60);
await waitFor(`${grafana}/api/health`, 120);
for (const [path, body] of EXPORTS) {
  const sent = await fetch(`${sink}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  check(sent.ok, `the sink takes ${path}`, `status ${String(sent.status)}`);
}

for (const uid of ["sink-loki", "sink-prometheus"]) {
  const health = await fetch(`${grafana}/api/datasources/uid/${uid}/health`);
  const text = await health.text();
  check(health.ok, `Grafana gives the health of ${uid} as OK`, `status ${String(health.status)}: ${text.slice(0, 500)}`);
}
// The health check of the Tempo data source runs in the browser: it reads `/api/echo` through the proxy of Grafana.
const echo = await fetch(`${grafana}/api/datasources/proxy/uid/sink-tempo/api/echo`);
const echoText = await echo.text();
check(echo.ok && echoText === "echo", "Grafana reads the echo of sink-tempo through its proxy", `status ${String(echo.status)}: ${echoText.slice(0, 500)}`);

const log = await dsQuery({ datasource: { uid: "sink-loki", type: "loki" }, expr: '{service="grafana-check"}', queryType: "range", maxLines: 10 });
check(log.status === 200 && log.text.includes(LINE), "Grafana reads one log line from the Loki API", `status ${String(log.status)}: ${log.text.slice(0, 800)}`);

check(
  log.text.includes(`"trace_id":"${TRACE}"`),
  "Grafana reads the trace id of the log line as the label of the link to its trace",
  `status ${String(log.status)}: ${log.text.slice(0, 800)}`,
);
// The link from a span to its logs in Grafana gives this query: the service and the trace id of the span.
const traced = await dsQuery({ datasource: { uid: "sink-loki", type: "loki" }, expr: `{service="grafana-check"} | trace_id="${TRACE}"`, queryType: "range", maxLines: 10 });
check(traced.status === 200 && traced.text.includes(LINE), "Grafana reads the log line of one trace by its trace id from the Loki API", `status ${String(traced.status)}: ${traced.text.slice(0, 800)}`);

const series = await dsQuery({ datasource: { uid: "sink-prometheus", type: "prometheus" }, expr: "grafana_check_requests", range: true, instant: false, intervalMs: 15_000, maxDataPoints: 500 });
check(series.status === 200 && /grafana\.check\.requests/.test(series.text) && /\b5\b/.test(series.text), "Grafana reads one series from the Prometheus API", `status ${String(series.status)}: ${series.text.slice(0, 800)}`);

const span = await dsQuery({ datasource: { uid: "sink-tempo", type: "tempo" }, queryType: "traceId", query: TRACE });
check(span.status === 200 && span.text.includes(SPAN_NAME), "Grafana reads one trace from the Tempo API", `status ${String(span.status)}: ${span.text.slice(0, 800)}`);

// The backend of the Tempo data source does not run a TraceQL search. The browser sends it through the proxy of Grafana.
const searchQuery = new URLSearchParams({ q: '{ resource.service.name = "grafana-check" }', start: String(Math.floor(nowMs / 1000) - 900), end: String(Math.ceil(nowMs / 1000) + 60) });
const search = await fetch(`${grafana}/api/datasources/proxy/uid/sink-tempo/api/search?${searchQuery.toString()}`);
const searchText = await search.text();
check(search.ok && searchText.includes(TRACE), "Grafana reads one TraceQL search from the Tempo API through its proxy", `status ${String(search.status)}: ${searchText.slice(0, 800)}`);

if (failures > 0) {
  printer.status("fail", `${String(failures)} checks failed`);
  process.exit(1);
}
printer.status("ok", "Grafana reads the sink as three data sources");
