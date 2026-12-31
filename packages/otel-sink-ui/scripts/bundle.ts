// The browser bundle of the views, for a page with no bundler: one ES module (dist/bundle/otel-sink-ui.js), its CSS,
// the icons of Grafana (dist/bundle/img/icons) and a demo page on the sample data (dist/bundle/demo.html). It prints
// the size, raw and gzip, and fails above the size limit.
import { build, type Plugin } from "esbuild";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { createPrinter } from "@mark1russell7/text/print";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shims = join(root, "scripts", "shims");
const out = join(root, "dist", "bundle");
/** The gzip size limit of the bundle. It was 0.56 MB in the first version. The limit leaves room for the next views. */
const GZIP_LIMIT = 1_000_000;

// The icons of @grafana/ui: an icon loads from `<build path>img/icons/`, and the bundle sets the build path to its folder.
const ui = createRequire(join(root, "package.json")).resolve("@grafana/ui");
const icons = join(ui.slice(0, ui.lastIndexOf("dist")), "dist", "public", "img", "icons");

const trim: Plugin = {
  name: "trim",
  setup(b) {
    // No view uses a code editor, so Monaco (3.3 MB) becomes a module of empty parts.
    b.onResolve({ filter: /^(monaco-editor|@monaco-editor\/react)(\/.*)?$/ }, () => ({ path: join(shims, "monaco.ts") }));
    // The editors of @grafana/ui on CodeMirror (0.7 MB) load on demand, and one file has no parts on demand. Each of these
    // imports gives a module of empty parts too.
    b.onResolve({ filter: /^\.\/(BaseCodeEditor|DiffEditor|DataLinkInputImplementation|QueryInputImplementation)\.mjs$/ }, (a) =>
      a.kind === "dynamic-import" && a.importer.includes("@grafana") ? { path: join(shims, "codemirror.ts") } : undefined,
    );
    // Ten years of time zone data, not all of it.
    b.onResolve({ filter: /^moment-timezone$/ }, (a) =>
      b.resolve("moment-timezone/builds/moment-timezone-with-data-10-year-range.js", { resolveDir: a.resolveDir, kind: a.kind }),
    );
    // The CommonJS default import of this package gives the module object, not a component (React error 130), so
    // the import goes to a module that gives the component. It resolves from the folder of the importer.
    b.onResolve({ filter: /^react-custom-scrollbars-2$/ }, (a) => ({ path: "react-custom-scrollbars-2", namespace: "scrollbars", pluginData: a.resolveDir }));
    b.onLoad({ filter: /.*/, namespace: "scrollbars" }, (a) => ({
      contents:
        'import * as m from "react-custom-scrollbars-2/lib/index.js"; const Scrollbars = m.Scrollbars ?? m.default?.Scrollbars ?? m.default; export default Scrollbars; export { Scrollbars };',
      resolveDir: a.pluginData,
      loader: "js",
    }));
  },
};

mkdirSync(out, { recursive: true });
cpSync(icons, join(out, "img", "icons"), { recursive: true });
// @grafana/ui does not have the spinner icon: a Grafana server adds it. The package has its own.
cpSync(join(root, "scripts", "icons"), join(out, "img", "icons"), { recursive: true });
await build({
  entryPoints: [join(root, "src", "bundle.ts")],
  outfile: join(out, "otel-sink-ui.js"),
  bundle: true,
  minify: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  legalComments: "linked",
  logLevel: "warning",
  loader: { ".svg": "dataurl", ".png": "dataurl", ".woff": "file", ".woff2": "file", ".ttf": "file", ".css": "css" },
  assetNames: "assets/[name]-[hash]",
  define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
  plugins: [trim],
});

const print = createPrinter({ out: process.stdout, err: process.stderr });
const js = readFileSync(join(out, "otel-sink-ui.js"));
const gzip = gzipSync(js, { level: 9 }).length;
print.line(`otel-sink-ui.js: ${(js.length / 1e6).toFixed(2)} MB, gzip ${(gzip / 1e6).toFixed(2)} MB (limit ${(GZIP_LIMIT / 1e6).toFixed(2)} MB)`);
if (gzip > GZIP_LIMIT) {
  print.error("The bundle is above its gzip size limit.");
  process.exitCode = 1;
}

// The demo: the views on the sample data. ?mode=light|dark, ?now=<ms> for a fixed clock. The other keys are the
// shareable link of the view, and the demo keeps the URL current: ?tab=logs|traces|metrics|profiles, ?service=<name>,
// ?range=15m|1h|6h|24h|7d, ?trace=<trace id> and ?span=<span id> to open one trace and the details of one of its spans,
// ?logql=<query> to run one LogQL query in the logs view, ?promql=<query> to open the metrics view and run one PromQL
// query, ?traceql=<query> to open the saved view "TraceQL" and run one TraceQL query, ?saved=search|traceql|shape|service-graph.
writeFileSync(
  join(out, "demo.html"),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>otel-sink-ui demo</title>
<link rel="stylesheet" href="./otel-sink-ui.css">
<style>html,body,#root{margin:0;height:100%}</style>
</head>
<body>
<div id="root"></div>
<script type="module">
import { mount, sampleQuery } from "./otel-sink-ui.js";
const p = new URLSearchParams(location.search);
const now = Number(p.get("now")) || Date.now();
mount(document.getElementById("root"), { query: sampleQuery(now), mode: p.get("mode") === "light" ? "light" : "dark", now: () => now, link: true });
</script>
</body>
</html>
`,
);

// The entry `./dashboards` of the package: the mount of a dashboard from the one bundle, so a page loads React and
// @grafana/ui only one time.
writeFileSync(join(out, "dashboards.js"), 'export { mountDashboard as mount, DashboardPage, sampleDashboard, sampleDashboards, sampleQuery } from "./otel-sink-ui.js";\n');

// The demo of a dashboard: the sample dashboard, with one panel of each panel type, on the sample data. ?mode=light|dark,
// ?now=<ms> for a fixed clock, ?range=15m|1h|6h|24h|7d, ?edit=1 to open the edit mode.
writeFileSync(
  join(out, "dashboard.html"),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>otel-sink-ui dashboard demo</title>
<link rel="stylesheet" href="./otel-sink-ui.css">
<style>html,body,#root{margin:0;min-height:100%}</style>
</head>
<body>
<div id="root"></div>
<script type="module">
import { mountDashboard, sampleDashboard, sampleDashboards, sampleQuery } from "./otel-sink-ui.js";
const p = new URLSearchParams(location.search);
const now = Number(p.get("now")) || Date.now();
mountDashboard(document.getElementById("root"), { query: sampleQuery(now), dashboard: sampleDashboard(), mode: p.get("mode") === "light" ? "light" : "dark", now: () => now, range: p.get("range") || "1h", editing: p.get("edit") === "1", dashboards: sampleDashboards(), events: {} });
</script>
</body>
</html>
`,
);
