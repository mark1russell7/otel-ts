// The screenshot gate of the views: it serves dist/bundle with the content security policy of a page of the site
// (no eval, connect-src 'self'), opens the demo in headless Chrome at 1280 and 390 wide, in dark and light, and writes
// a PNG of each to the folder of its argument. It fails in these conditions:
//
// - a view does not render;
// - the page is wider than its screen, or a form control is wider than its box;
// - the page asks for a file that the bundle does not have, or makes a request to another origin;
// - the policy refuses anything other than the eval probe of zod (zod catches it).
//
// Headless Chrome keeps a window at least 500 px wide. Thus the gate opens the demo in an iframe of the width of the
// screen, in a frame page of the gate. The frame page copies the DOM of the demo into a template, because --dump-dom
// gives only the DOM of the top page.
//
// Use: node scripts/shots.mjs <out folder>. CHROME names the Chrome binary.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Chrome runs async: the server of this process answers its requests while it runs.
const run = promisify(execFile);

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "bundle");
const out = resolve(process.argv[2] ?? join(root, "..", "shots"));
const chrome =
  process.env.CHROME ??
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

const TYPES = {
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

/** The frame page of the gate: the demo in an iframe of the width of the screen, and a copy of its DOM */
const framePage = (src, width, height) => `<!doctype html><html><head><meta charset="utf-8"><title>gate</title>
<style>html, body { margin: 0; overflow: hidden; background: #808080; } iframe { display: block; border: 0; }</style></head><body>
<iframe id="demo" src="${src}" style="width: ${width}px; height: ${height}px"></iframe>
<template id="demo-dom"></template>
<script>setInterval(() => { const d = document.getElementById("demo").contentDocument; if (d && d.body) document.getElementById("demo-dom").innerHTML = d.body.innerHTML; }, 250);</script>
</body></html>`;

/** The paths that the page asked for and the server did not have */
const missing = new Set();

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/gate-frame.html") {
    const width = Number(url.searchParams.get("w"));
    const height = Number(url.searchParams.get("h"));
    const src = url.searchParams.get("src") ?? "";
    if (!src.startsWith("/demo.html?")) return void res.writeHead(400).end();
    res.writeHead(200, { "content-type": "text/html", "content-security-policy": POLICY });
    return void res.end(framePage(src.replaceAll('"', "&quot;"), width, height));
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
  if (file.endsWith("demo.html")) body = Buffer.from(String(body).replace("<body>", `<body>${CATCHER}`));
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-security-policy": POLICY });
  res.end(body);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const port = server.address().port;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const problems = [];
const report = [];
mkdirSync(out, { recursive: true });
try {
  for (const [width, height] of [
    [1280, 1200],
    [390, 1500],
  ]) {
    for (const mode of ["dark", "light"]) {
      const src = `/demo.html?mode=${mode}&now=${NOW}`;
      const url = `http://127.0.0.1:${port}/gate-frame.html?w=${width}&h=${height}&src=${encodeURIComponent(src)}`;
      const profile = mkdtempSync(join(tmpdir(), "sink-ui-shot-"));
      const flags = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-sandbox", "--hide-scrollbars", `--user-data-dir=${profile}`, `--window-size=${width},${height}`, "--virtual-time-budget=10000"];
      const name = `logs-${width}-${mode}`;
      try {
        await run(chrome, [...flags, `--screenshot=${join(out, `${name}.png`)}`, url], { timeout: 90_000 });
        const top = (await run(chrome, [...flags, "--dump-dom", url], { timeout: 90_000, maxBuffer: 64 << 20 })).stdout;
        // Only the copy of the demo DOM in the template.
        const dom = /<template id="demo-dom">([\s\S]*)<\/template>/.exec(top)?.[1] ?? "";
        const count = (re) => (dom.match(re) ?? []).length;
        const facts = { records: count(/<li data-severity=/g), charts: count(/class="u-over"/g), tabs: count(/role="tab"/g) };
        // Only the report element: the source of the catcher has the word GATE too.
        const reportTag = /<pre id="gate-report"([^>]*)>([^<]*)<\/pre>/.exec(dom);
        const attr = (key) => new RegExp(`data-${key}="([^"]*)"`).exec(reportTag?.[1] ?? "")?.[1] ?? "";
        const lines = [...new Set((reportTag?.[2] ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("GATE ")))];
        const viewport = Number(attr("viewport"));
        const client = Number(attr("client"));
        const page = Number(attr("page"));
        report.push(`${name}: ${JSON.stringify({ ...facts, viewport, page })}`, ...lines.map((l) => `  ${l}`));
        if (viewport !== width) problems.push(`${name}: the screen is ${viewport} px wide, not ${width} px`);
        if (page > client) problems.push(`${name}: the page is ${page} px wide, wider than its screen of ${client} px (${attr("over").replaceAll("&gt;", ">")})`);
        if (attr("wide") !== "") problems.push(`${name}: a form control is wider than its box: ${attr("wide")}`);
        if (facts.records === 0) problems.push(`${name}: the logs view shows no record`);
        if (facts.charts === 0) problems.push(`${name}: the log volume chart did not render`);
        if (facts.tabs < 4) problems.push(`${name}: the tabs did not render`);
        for (const line of lines) if (!/^GATE csp script-src eval$/.test(line)) problems.push(`${name}: ${line}`);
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
