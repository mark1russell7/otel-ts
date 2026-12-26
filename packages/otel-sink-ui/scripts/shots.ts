// The screenshot gate of the views: it serves dist/bundle with the content security policy of a page of the site
// (no eval, connect-src 'self'), opens the demo in headless Chrome at 1280 and 390 wide, in dark and light, and writes
// a PNG of each view (the logs, the trace search, one failed trace with its span details, events and links) to the folder of its
// argument. It also shows the series of a LogQL metric query, the problem of a refused LogQL query and the recent
// queries. In the metrics view, it shows the series of a PromQL query and the problem of a refused PromQL query. In the
// saved view "TraceQL", it shows the traces of a TraceQL query and the problem of a refused one. It opens a shareable
// link too, and the link of a split view. It opens the sample dashboard with one panel of each panel type, in a taller
// screen. It fails in these conditions:
//
// - a view does not render;
// - the page does not open the view of the link, or does not write its view into the URL;
// - a split view does not show two panes at 1280, or shows two panes at 390;
// - the page is wider than its screen, or a form control is wider than its box;
// - a text starts past the left edge of the screen, or two texts overlap (the text probe of site-pages);
// - the page asks for a file that the bundle does not have, or makes a request to another origin;
// - the policy refuses anything other than the eval probe of zod (zod catches it).
//
// Headless Chrome keeps a window at least 500 px wide. Thus the gate opens the demo in an iframe of the width of the
// screen, in a frame page of the gate. The frame page copies the DOM of the demo and the search part of its URL into a
// template, because --dump-dom gives only the DOM of the top page.
//
// Use: node scripts/shots.ts <out folder>. CHROME names the Chrome binary.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { TEXT_LAYOUT } from "@mark1russell7/site-pages";
import { HISTORY_KEY, type PastQuery } from "../src/history.ts";
import { metricQuery } from "../src/metrics.ts";
import { sampleSpans } from "../src/sample.ts";
import { linkSearch } from "../src/link.ts";
import { GATE_LINK, GATE_SPLIT, readGate, type GateView } from "./gate.ts";

// Chrome runs async: the server of this process answers its requests while it runs.
const run = promisify(execFile);

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "bundle");
const out = resolve(process.argv[2] ?? join(root, "..", "shots"));
const chrome =
  process.env["CHROME"] ??
  ["C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"].find((p) => existsSync(p));
if (chrome === undefined) throw new Error("No Chrome binary: set CHROME.");

/**
 * The policy of a page of the site. One difference: frame-ancestors is 'self' and not 'none', so the frame page of the
 * gate can hold the demo. It changes no rule for scripts, styles or requests.
 */
const POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain",
};

/**
 * The catcher of the demo page: a report of each error, each refusal of the policy and each request to another origin.
 * It also records the width of the screen and of the page, and the elements that go past the right edge of the screen.
 */
const CATCHER = `<pre id="gate-report" hidden></pre><script>
const gateLine = (t) => document.getElementById("gate-report").append("GATE " + t + "\\n");
addEventListener("error", (e) => gateLine("error " + (e.message || "") + " @" + (e.filename || "") + ":" + (e.lineno || "")));
addEventListener("unhandledrejection", (e) => gateLine("rejection " + String(e.reason && (e.reason.stack || e.reason)).slice(0, 400)));
document.addEventListener("securitypolicyviolation", (e) => gateLine("csp " + e.violatedDirective + " " + e.blockedURI));
new PerformanceObserver((list) => { for (const r of list.getEntries()) if (!r.name.startsWith(location.origin)) gateLine("request " + r.name); }).observe({ type: "resource", buffered: true });
const gateName = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (e.getAttribute("data-view") ? "[data-view=" + e.getAttribute("data-view") + "]" : "") + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\\s+/).slice(0, 2).join(".") : "");
setInterval(() => {
  const r = document.getElementById("gate-report");
  const client = document.documentElement.clientWidth;
  r.dataset.viewport = innerWidth;
  r.dataset.client = client;
  r.dataset.page = document.documentElement.scrollWidth;
  // A form control wider than its box: for example a Grafana input with no border-box sizing.
  const wide = [];
  for (const e of document.body.querySelectorAll("input, button, select, textarea")) {
    const box = e.parentElement && e.parentElement.getBoundingClientRect();
    const own = e.getBoundingClientRect();
    if (box && box.width > 0 && own.width > box.width + 1) wide.push(gateName(e) + " " + Math.round(own.width) + " px in " + Math.round(box.width) + " px");
    if (wide.length >= 5) break;
  }
  r.dataset.wide = wide.join(", ");
  // Text past the left edge of the screen and texts that overlap: the shared probe of site-pages. The JSON is in the form
  // of a part of a URL, so the dump of the DOM changes no character of it.
  r.dataset.layout = encodeURIComponent(JSON.stringify(${TEXT_LAYOUT}));
  if (document.documentElement.scrollWidth <= client) return r.dataset.over = "";
  const over = [];
  for (const e of document.body.querySelectorAll("*")) {
    const right = e.getBoundingClientRect().right;
    if (right > client + 1 && !(e.parentElement && e.parentElement.getBoundingClientRect().right > client + 1)) over.push(gateName(e) + " to " + Math.round(right));
    if (over.length >= 5) break;
  }
  r.dataset.over = over.join(", ");
}, 250);
</script>`;

/**
 * The frame page of the gate: the demo in an iframe of the width of the screen, and a copy of its DOM. With `past`, it
 * stores these queries as the history of the browser before the demo loads, and opens the list of the recent queries.
 */
const framePage = (src: string, width: number, height: number, past: readonly PastQuery[] = []): string => `<!doctype html><html><head><meta charset="utf-8"><title>gate</title>
<style>html, body { margin: 0; overflow: hidden; background: #808080; } iframe { display: block; border: 0; }</style></head><body>
<script>const past = ${JSON.stringify(past)}; if (past.length > 0) localStorage.setItem("${HISTORY_KEY}", JSON.stringify(past));</script>
<iframe id="demo" src="${src}" style="width: ${width}px; height: ${height}px"></iframe>
<template id="demo-dom"></template>
<script>setInterval(() => { const d = document.getElementById("demo").contentDocument; const t = document.getElementById("demo-dom"); if (!d || !d.body) return; if (past.length > 0) d.querySelector('[data-testid="recent-queries"][aria-expanded="false"]')?.click(); t.innerHTML = d.body.innerHTML; t.dataset.url = d.location.search; }, 250);</script>
</body></html>`;

/** The fixed clock of the demo, so each run shows the same records */
const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

/** A failed sample trace at the fixed clock, and its child span that failed: the trace view opens it with its details. */
const FAILED = sampleSpans(NOW, 11);
const failedSpan = FAILED.find((s) => s.status === 2 && s.parentId !== null);

/** The views of the gate, each with the search of its demo page. The search has only ids of the sample. */
const VIEWS: readonly { readonly name: GateView; readonly search: string; readonly past?: readonly PastQuery[] }[] = [
  { name: "logs", search: "" },
  { name: "traces", search: "&tab=traces" },
  { name: "trace", search: `&tab=traces&trace=${failedSpan?.traceId ?? ""}&span=${failedSpan?.spanId ?? ""}` },
  { name: "logql", search: `&logql=${encodeURIComponent('sum by (service) (count_over_time({service=~".+"}[5m]))')}` },
  // A sink refuses line_format, and the sample refuses it too: the view shows the problem and marks its position.
  { name: "logql-problem", search: `&logql=${encodeURIComponent('{service="checkout"} |= "503" | line_format "{{.body}}"')}` },
  // The open list of the recent queries, under the LogQL box. One query is longer than the narrow screen.
  {
    name: "recent",
    search: `&logql=${encodeURIComponent('count_over_time({service="checkout"}[5m])')}`,
    past: [
      { language: "LogQL", query: 'sum by (service) (count_over_time({service=~".+"} |= "a text that is longer than the narrow screen" [5m]))' },
      { language: "LogQL", query: '{service="checkout"} |= "503"' },
    ],
  },
  // The query of a picked metric: the page opens the metrics view, and the picker shows the metric.
  { name: "metrics", search: `&promql=${encodeURIComponent(metricQuery("nodejs.eventloop.delay.max"))}` },
  // A sink answers offset, and the sample refuses it: the view shows the problem and marks its position.
  { name: "promql-problem", search: `&promql=${encodeURIComponent("max by (service) (nodejs_eventloop_delay_max offset 1h)")}` },
  // The failed spans of the sample, with a field of select
  { name: "traceql", search: `&traceql=${encodeURIComponent("{ status = error } | select(statusMessage, duration)")}` },
  // No sink answers the descendant operator: the view shows the problem and marks its position.
  { name: "traceql-problem", search: `&traceql=${encodeURIComponent('{ resource.service.name = "gateway" } >> { status = error }')}` },
  // The flame graph of the sample CPU profiles
  { name: "profiles", search: "&tab=profiles" },
  // The service graph of the sample: five services, and errors on the calls from checkout to payments
  { name: "service-graph", search: "&tab=traces&saved=service-graph" },
  // A shareable link: the page opens its tab, service and range, and writes its full view back into the URL.
  { name: "link", search: `&${linkSearch(GATE_LINK)}` },
  // A split view: two panes side by side at 1280, and only the left pane at 390.
  { name: "split", search: `&${linkSearch(GATE_SPLIT)}` },
  // The sample dashboard: a panel of each panel type, on the page dashboard.html
  { name: "dashboard", search: "" },
];

/** The height of the screen of a view. The dashboard is taller than the views, so its screen shows each of its panels. */
const heightOf = (view: GateView, width: number, height: number): number => (view !== "dashboard" ? height : width >= 1000 ? 2600 : 7600);

/** The paths that the page asked for and the server did not have */
const missing = new Set<string>();

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/gate-frame.html") {
    // The frame page takes only checked values: two sizes in pixels and a mode. It writes no text of the request.
    const width = Number(url.searchParams.get("w"));
    const height = Number(url.searchParams.get("h"));
    const mode = url.searchParams.get("mode") === "light" ? "light" : "dark";
    const view = VIEWS.find((v) => v.name === url.searchParams.get("view")) ?? VIEWS[0];
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return void res.writeHead(400).end();
    res.writeHead(200, { "content-type": "text/html", "content-security-policy": POLICY });
    const page = view?.name === "dashboard" ? "dashboard.html" : "demo.html";
    return void res.end(framePage(`/${page}?mode=${mode}&now=${NOW}${view?.search ?? ""}`, width, height, view?.past));
  }
  const path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
  const file = join(root, path === "" ? "demo.html" : path);
  if (!file.startsWith(root) || !existsSync(file)) {
    // A file that the page asks for and the bundle does not have (for example the icons of a Grafana server).
    if (!url.pathname.startsWith("/favicon.ico")) missing.add(url.pathname);
    res.writeHead(404).end();
    return;
  }
  let body = readFileSync(file);
  if (file.endsWith("demo.html") || file.endsWith("dashboard.html")) body = Buffer.from(String(body).replace("<body>", () => `<body>${CATCHER}`));
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-security-policy": POLICY });
  res.end(body);
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const port = (server.address() as AddressInfo).port;

const problems: string[] = [];
const report: string[] = [];
mkdirSync(out, { recursive: true });
try {
  for (const [width, screen] of [
    [1280, 1200],
    [390, 1500],
  ] as const) {
    for (const [mode, view] of ["dark", "light"].flatMap((m) => VIEWS.map((v) => [m, v.name] as const))) {
      const height = heightOf(view, width, screen);
      const url = `http://127.0.0.1:${port}/gate-frame.html?w=${width}&h=${height}&mode=${mode}&view=${view}`;
      const profile = mkdtempSync(join(tmpdir(), "sink-ui-shot-"));
      const flags = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-sandbox", "--hide-scrollbars", `--user-data-dir=${profile}`, `--window-size=${width},${height}`, "--virtual-time-budget=10000"];
      const name = `${view}-${width}-${mode}`;
      try {
        await run(chrome, [...flags, `--screenshot=${join(out, `${name}.png`)}`, url], { timeout: 90_000 });
        const top = (await run(chrome, [...flags, "--dump-dom", url], { timeout: 90_000, maxBuffer: 64 << 20 })).stdout;
        const read = readGate(top, name, width, view);
        const { records, charts, tabs, viewport, page } = read;
        report.push(`${name}: ${JSON.stringify({ records, charts, tabs, viewport, page })}`, ...read.lines.map((l) => `  ${l}`));
        problems.push(...read.problems);
      } finally {
        rmSync(profile, { recursive: true, force: true });
      }
    }
  }
} finally {
  server.close();
}
for (const path of missing) problems.push(`the page asked for a file that the bundle does not have: ${path}`);
writeFileSync(join(out, "report.txt"), [...report, ...problems.map((p) => `PROBLEM ${p}`)].join("\n") + "\n");
process.stdout.write(report.join("\n") + "\n");
if (problems.length > 0) {
  process.stderr.write(problems.join("\n") + "\n");
  process.exitCode = 1;
}
