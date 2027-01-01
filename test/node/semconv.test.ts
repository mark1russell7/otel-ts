/**
 * The semantic conventions of the telemetry of otel-ts. The registry in `semconv/model` defines our own attributes,
 * events and metrics over the conventions of OpenTelemetry. CI checks the registry and the samples of
 * `semconv/samples` with OpenTelemetry Weaver (`weaver registry live-check`).
 *
 * This file pins the samples of otel-ts to the code: it makes them from the real record builders and compares them
 * with the file. `UPDATE_SEMCONV_SAMPLES=1` writes the file. It also holds the gate of the exceptions. Each name
 * of the registry outside the namespaces `otel_ts.`, `otel_sink.` and `lag.` has an exception with a reason and an end,
 * and no new name gets one: a name of our own takes our own namespace. The service runner owns the namespaces `loop.`,
 * `pool.` and `service.part.`, and only its file `service.yaml` can define a name in them. The estimates of a network
 * path have the namespace `netdiag.` in the file `netdiag.yaml` in the same way.
 * The samples of `init()` and of the Node entries have their own tests (`semconv-init.test.ts`,
 * `semconv-entries.test.ts`).
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ErrorRecord } from "../../src/error-record.js";
import { revivedRecord, staleMarkRecord, toOtlpLogs, type PageHealthRecord } from "../../src/page-health.js";
import { PAGE_USAGE_EVENTS, toOtlpUsageLogs, type PageUsageRecord } from "../../src/page-usage.js";
import { browserAttributes } from "../../src/resource.js";
import { weaverSamples, type WeaverSample } from "../../src/weaver.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const semconv = join(root, "semconv");
const NOW = Date.UTC(2026, 11, 2, 9);
const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

/** The live mark of page-lifecycle-tracker, as the records of the entry take it */
type LiveMark = Parameters<typeof revivedRecord>[0];

const mark = (id: string, state: LiveMark["state"], beat = NOW - 30_000): LiveMark => ({
  v: 1,
  id,
  path: "/map",
  start: NOW - 60_000,
  beat,
  state,
  sample: { domNodes: 1200 },
  actions: ["zoom", "pan"],
});

/** An error record with each optional part: a code, two causes and a procedure */
const error: ErrorRecord = {
  format: "otel-ts.error/1",
  id: "rec-1",
  at: new Date(NOW - 4000).toISOString(),
  name: "TypeError",
  message: "tiles is undefined",
  code: "TILES_MISSING",
  causes: [
    { name: "TypeError", message: "tiles is undefined" },
    { name: "Error", message: "the tile server answered 503" },
  ],
  traceId: TRACE,
  spanId: SPAN,
  context: {},
  procedure: { name: "map.tiles", inputDigest: "sha256:9f2c" },
  attributes: { "url.path": "/map" },
};

/** One record of each event of page health */
const records = (): PageHealthRecord[] => [
  { event: "otel_ts.page.error", timeMs: NOW - 4000, basis: "unhandledrejection", path: "/map", loadId: "load-2", traceId: TRACE, spanId: SPAN, error },
  { event: "otel_ts.page.notice", timeMs: NOW - 3500, basis: "error", path: "/map", loadId: "load-2", notice: "ResizeObserver loop completed with undelivered notifications.", count: 10 },
  staleMarkRecord({ verdict: "crash", basis: "same-tab", probe: "lock", mark: mark("load-1", "visible"), age: 30_000 }, NOW - 3000),
  staleMarkRecord({ verdict: "hang", basis: "other-tab", probe: "ping", mark: mark("load-0", "visible", NOW - 20_000), age: 18_000 }, NOW - 2000),
  staleMarkRecord({ verdict: "discard", basis: "wasDiscarded", probe: "lock", mark: mark("load-3", "hidden", NOW - 50_000), age: 48_500 }, NOW - 1500),
  revivedRecord(mark("load-1", "visible"), NOW - 1000),
];

/** One record of each event of page usage */
const usage = (): PageUsageRecord[] => {
  const view = { viewId: "5f0c8f2e-5a0f-4f0e-9a51-0d5c0f2b7c11", route: "/orders/{id}/", role: "guest" } as const;
  return [
    { ...view, event: PAGE_USAGE_EVENTS.view, timeMs: NOW - 5000, navigation: "back-forward-cache" },
    { ...view, event: PAGE_USAGE_EVENTS.action, timeMs: NOW - 4000, action: "order.open", traceId: TRACE, spanId: SPAN },
    { ...view, event: PAGE_USAGE_EVENTS.vital, timeMs: NOW - 3000, navigation: "back-forward-cache", vital: { name: "lcp", value: 912.5, delta: 912.5, rating: "good" } },
    { ...view, event: PAGE_USAGE_EVENTS.error, timeMs: NOW - 2000, errorType: "TypeError" },
    { ...view, event: PAGE_USAGE_EVENTS.time, timeMs: NOW - 1000, visibleMs: 4000 },
  ];
};

/** The resource of a page in Chromium: the service and the browser attributes of the conventions */
const resource = {
  "service.name": "web",
  ...(browserAttributes({
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0",
    language: "en-US",
    userAgentData: { brands: [{ brand: "Chromium", version: "140" }], mobile: false, platform: "Linux" },
  }) as Record<string, string | number | boolean>),
};

/** This function compares the samples with their file, or writes the file when `UPDATE_SEMCONV_SAMPLES=1`. */
function pinSamples(file: string, samples: readonly WeaverSample[]): void {
  const text = `${JSON.stringify(samples, null, 2)}\n`;
  if (process.env["UPDATE_SEMCONV_SAMPLES"] === "1") writeFileSync(file, text);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(text));
}

describe("the samples of otel-ts for Weaver", () => {
  it("are the samples of the records of page health and page usage, with the resource of a page", () => {
    pinSamples(join(semconv, "samples", "otel-ts.json"), weaverSamples([toOtlpLogs(records(), resource), toOtlpUsageLogs(usage(), resource)]));
  });
});

describe("weaverSamples", () => {
  it("gives one sample for each distinct resource, then each log record, span and metric", () => {
    const res = { attributes: [{ key: "service.name", value: { stringValue: "api" } }] };
    const samples = weaverSamples([
      { resourceLogs: [{ resource: res, scopeLogs: [{ logRecords: [{ eventName: "a.b", severityNumber: 9, body: { intValue: "7" }, attributes: [{ key: "k", value: { arrayValue: { values: [{ stringValue: "x" }, { boolValue: true }] } } }, { key: "none" }] }] }] }] },
      { resourceSpans: [{ resource: res, scopeSpans: [{ spans: [{ traceId: TRACE, spanId: SPAN, name: "GET /", kind: 2, attributes: [{ key: "http.response.status_code", value: { intValue: 200 } }] }] }] }] },
      {
        resourceMetrics: [
          {
            scopeMetrics: [
              {
                metrics: [
                  { name: "c", unit: "{row}", sum: { isMonotonic: true, dataPoints: [{ asInt: "3", attributes: [{ key: "d", value: { doubleValue: 0.5 } }] }] } },
                  { name: "u", sum: { dataPoints: [{ asDouble: -1 }] } },
                  { name: "g", unit: "By", gauge: { dataPoints: [{ asDouble: 2 }] } },
                  { name: "h", unit: "s", histogram: { dataPoints: [{ count: "4", sum: 1.5 }] } },
                ],
              },
            ],
          },
        ],
      },
    ]);
    expect(samples).toEqual([
      { resource: { attributes: [{ name: "service.name", value: "api" }] } },
      { log: { event_name: "a.b", severity_number: 9, severity_text: "", body: "7", attributes: [{ name: "k", value: ["x", true] }] } },
      { span: { name: "GET /", kind: "server", attributes: [{ name: "http.response.status_code", value: 200 }] } },
      { metric: { name: "c", instrument: "counter", unit: "{row}", data_points: [{ value: 3, attributes: [{ name: "d", value: 0.5 }] }] } },
      { metric: { name: "u", instrument: "updowncounter", unit: "", data_points: [{ value: -1, attributes: [] }] } },
      { metric: { name: "g", instrument: "gauge", unit: "By", data_points: [{ value: 2, attributes: [] }] } },
      { metric: { name: "h", instrument: "histogram", unit: "s", data_points: [{ count: 4, sum: 1.5, attributes: [] }] } },
    ]);
  });
});

/** One exception of the registry: names outside our namespaces, why, and the roadmap item that ends it */
interface Exception {
  readonly names: readonly string[];
  readonly rule: string;
  readonly reason: string;
  readonly end: string;
}

/** The names that the YAML files of the registry define: attributes, events and metrics (not the references) */
function definitions(): { readonly file: string; readonly name: string }[] {
  const names: { file: string; name: string }[] = [];
  for (const file of readdirSync(join(semconv, "model")).filter((name) => name.endsWith(".yaml") && name !== "manifest.yaml")) {
    for (const line of readFileSync(join(semconv, "model", file), "utf8").split(/\r?\n/)) {
      const match = /^ {6}- id: (\S+)$/.exec(line) ?? /^ {4}(?:name|metric_name): (\S+)$/.exec(line);
      if (match?.[1]) names.push({ file, name: match[1] });
    }
  }
  return names;
}

/**
 * This function tells if a name is in the namespace of its owner. The namespaces of the service runner and of netdiag
 * count only in their own files, which two tests of otel-sink compare with the installed packages.
 */
const inOwnNamespace = ({ file, name }: { readonly file: string; readonly name: string }): boolean =>
  /^(otel_ts|otel_sink|lag)\./.test(name) || (file === "service.yaml" && /^(loop|pool|service\.part)\./.test(name)) || (file === "netdiag.yaml" && name.startsWith("netdiag.")) || (file === "sqlite.yaml" && name.startsWith("sqlite."));

/**
 * The largest count of names of each exception, by the roadmap item that ends it. A rename lowers a count. No name joins:
 * a new name of otel-ts or otel-sink goes into `otel_ts.` or `otel_sink.`. Only an update of lag or of an
 * instrumentation can bring a new name that is not ours, and its PR raises the count here.
 */
const MOST_EXCEPTED_NAMES: Readonly<Record<string, number>> = { S4: 12, S5: 79, S6: 1, S7: 3, S8: 2 };

describe("the exceptions of the registry", () => {
  const exceptions = JSON.parse(readFileSync(join(semconv, "exceptions.json"), "utf8")) as Exception[];
  const roadmap = readFileSync(join(root, "docs", "ROADMAP.md"), "utf8");
  const defined = definitions();
  const names = defined.map(({ name }) => name);

  it("the registry defines names", () => {
    expect(names).toContain("otel_ts.page.error");
    expect(names).toContain("otel_sink.store.rows");
  });

  it("cover each name outside the namespace of its owner", () => {
    const excepted = new Set(exceptions.flatMap((exception) => exception.names));
    expect(defined.filter((definition) => !inOwnNamespace(definition) && !excepted.has(definition.name))).toEqual([]);
  });

  it("let only the file of the service runner define a name in the namespaces of the runner", () => {
    expect(defined.some(({ file, name }) => file === "service.yaml" && name === "loop.rounds")).toBe(true);
    expect(inOwnNamespace({ file: "signals.yaml", name: "loop.rounds" })).toBe(false);
    expect(inOwnNamespace({ file: "service.yaml", name: "service.restarts" })).toBe(false);
  });

  it("let only the file of the network estimates define a name in the namespace of netdiag", () => {
    expect(defined.filter(({ file }) => file === "netdiag.yaml").map(({ name }) => name)).toEqual(expect.arrayContaining(["netdiag.delay", "netdiag.loss"]));
    expect(inOwnNamespace({ file: "signals.yaml", name: "netdiag.loss" })).toBe(false);
    expect(inOwnNamespace({ file: "netdiag.yaml", name: "loss" })).toBe(false);
  });

  it("let only the file of the SQLite package define a name in its namespace", () => {
    expect(defined.filter(({ file }) => file === "sqlite.yaml").map(({ name }) => name)).toContain("sqlite.checkpoint.request.duration");
    expect(inOwnNamespace({ file: "signals.yaml", name: "sqlite.checkpoint.files" })).toBe(false);
    expect(inOwnNamespace({ file: "sqlite.yaml", name: "checkpoint.files" })).toBe(false);
  });

  it("take no new name", () => {
    const counts: Record<string, number> = {};
    for (const { end, names: excepted } of exceptions) counts[end] = (counts[end] ?? 0) + excepted.length;
    expect(Object.entries(counts).filter(([end, count]) => count > (MOST_EXCEPTED_NAMES[end] ?? 0))).toEqual([]);
  });

  it("name only names of the registry, so an exception ends with its name", () => {
    expect(exceptions.flatMap((exception) => exception.names).filter((name) => !names.includes(name))).toEqual([]);
  });

  it("each have a rule, a reason and an end that is an open item of the roadmap", () => {
    for (const exception of exceptions) {
      expect(exception.rule.length).toBeGreaterThan(0);
      expect(exception.reason.length).toBeGreaterThan(0);
      const row = roadmap.split("\n").find((line) => line.startsWith(`| ${exception.end} |`));
      expect(row, exception.end).toBeDefined();
      expect(row?.split("|")[3]?.trim(), exception.end).not.toBe("done");
    }
  });
});
