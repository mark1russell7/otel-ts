/**
 * The tests of the import and the export of the JSON model of a Grafana dashboard: a round trip of each dashboard
 * (export, then import, gives the same dashboard), a round trip of a Grafana file (import, then export, gives the same
 * panels), the report of each part that does not import, and the library panels of `__elements`.
 */
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { allPanels, isRow, readDashboard, type Dashboard, type DashboardItem, type DashboardPanel } from "./dashboard.ts";
import { fromGrafana, queryOfGrafana, toGrafana, type GrafanaImport } from "./dashboard-grafana.ts";
import { sampleDashboard } from "./sample-dashboard.ts";
import { dashboardArb } from "../test/dashboard-arb.ts";

/** This function gives the import, or fails the test with the problem. */
const imported = (data: unknown): GrafanaImport => {
  const read = fromGrafana(data);
  if ("problem" in read) throw new Error(read.problem);
  return read;
};

/** This function gives a JSON copy of a value, as a file gives it. */
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** This function gives the items of a dashboard with each id changed to its place in the order of the items. */
const byOrder = (dashboard: Dashboard): DashboardItem[] => {
  let n = 0;
  const panel = (one: DashboardPanel): DashboardPanel => ({ ...one, id: String(n++) });
  return dashboard.panels.map((item) => (isRow(item) ? { ...item, id: String(n++), panels: item.panels.map(panel) } : panel(item)));
};

/** A dashboard as Grafana 11 exports it for an other instance */
const GRAFANA_FILE = {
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

describe("the export and the import of a dashboard", () => {
  it("gives the same dashboard: export, then import, of each dashboard", () => {
    fc.assert(
      fc.property(dashboardArb, fc.constantFrom("15m", "1h", "6h", "24h", "7d"), (dashboard, range) => {
        const read = imported(json(toGrafana(dashboard, { uid: "u1", tags: ["a", "b"], range })));
        expect(read.dashboard).toEqual(dashboard);
        expect(read.uid).toBe("u1");
        expect(read.tags).toEqual(["a", "b"]);
        expect(read.range).toBe(range);
      }),
      { seed: seedOf("otel-sink-ui grafana round trip"), numRuns: 300 },
    );
  });

  it("gives the same panels of the sample dashboard, with ids of numbers", () => {
    const sample = readDashboard(sampleDashboard()).dashboard;
    const read = imported(json(toGrafana(sample)));
    expect(byOrder(read.dashboard)).toEqual(byOrder(sample));
    expect(read.dashboard.variables).toEqual(sample.variables);
  });

  it("writes the JSON model that the import of Grafana takes", () => {
    const sample = readDashboard(sampleDashboard()).dashboard;
    const model = toGrafana(sample, { uid: "runtime", tags: ["nodejs"], version: 4 });
    expect(model).toMatchObject({ uid: "runtime", title: sample.title, tags: ["nodejs"], schemaVersion: 39, version: 4, time: { from: "now-1h", to: "now" }, refresh: "" });
    expect((model["__inputs"] as { name: string }[]).map((input) => input.name).sort()).toEqual(["DS_LOKI", "DS_PROMETHEUS", "DS_PYROSCOPE", "DS_TEMPO"]);
    const panels = model["panels"] as Record<string, unknown>[];
    const ids = panels.flatMap((panel) => [panel["id"], ...((panel["panels"] as { id: number }[] | undefined) ?? []).map((one) => one.id)]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => Number.isInteger(id))).toBe(true);
    const busy = panels.find((panel) => panel["title"] === "Busiest event loop");
    expect(busy).toMatchObject({
      type: "stat",
      gridPos: { x: 8, y: 0, w: 5, h: 5 },
      datasource: { type: "prometheus", uid: "${DS_PROMETHEUS}" },
      targets: [{ refId: "A", expr: "max(nodejs_eventloop_utilization)" }],
      fieldConfig: { defaults: { unit: "percentunit", thresholds: { mode: "absolute", steps: [{ color: "green", value: null }, { color: "green", value: 0 }, { color: "orange", value: 0.4 }, { color: "red", value: 0.6 }] } } },
      options: { reduceOptions: { calcs: ["lastNotNull"] } },
    });
    const traces = panels.find((panel) => panel["type"] === "traces");
    expect(traces).toMatchObject({ targets: [{ queryType: "traceql", query: '{resource.service.name="${service}"}', limit: 10 }] });
  });
});

describe("the import of a Grafana file", () => {
  const read = imported(GRAFANA_FILE);
  const panels = allPanels(read.dashboard);

  it("keeps the title, the uid, the tags, the variables, the auto refresh and the range", () => {
    expect(read.dashboard.title).toBe("Node.js runtime");
    expect(read.uid).toBe("node-runtime");
    expect(read.tags).toEqual(["nodejs", "runtime"]);
    expect(read.dashboard.variables).toEqual({ service: "checkout" });
    expect(read.dashboard.refreshMs).toBe(30_000);
    expect(read.range).toBe("6h");
  });

  it("keeps the place, the type, the query and the options of each panel", () => {
    expect(panels.map((panel) => [panel.id, panel.type])).toEqual([
      ["1", "timeseries"],
      ["2", "gauge"],
      ["3", "stat"],
      ["5", "logs"],
      ["7", "timeseries"],
    ]);
    expect(panels[0]).toEqual({
      id: "1",
      type: "timeseries",
      title: "Event loop delay",
      description: "The largest delay",
      gridPos: { x: 0, y: 0, w: 12, h: 8 },
      query: { lang: "promql", text: 'max by (service) (nodejs_eventloop_delay_max{service="${service}"})' },
      options: { unit: "s", fill: 10 },
    });
    expect(panels[1]?.options).toEqual({
      unit: "percentunit",
      min: 0,
      max: 1,
      reduce: "last",
      thresholds: [
        { value: 0.4, level: "warn" },
        { value: 0.6, level: "bad" },
      ],
    });
    expect(panels[3]).toMatchObject({ query: { lang: "logql", text: '{service="$service"} |= "error"' }, options: { limit: 50, wrap: true, time: true } });
    expect(panels[4]?.query).toEqual({ lang: "promql", text: "rate(http_requests_total[5m])" });
  });

  it("keeps the rows, and the panels of a folded row in the row", () => {
    const rows = read.dashboard.panels.filter(isRow);
    expect(rows.map((row) => [row.id, row.title, row.y, row.collapsed, row.panels.length])).toEqual([
      ["4", "Logs", 8, false, 0],
      ["6", "More", 17, true, 1],
    ]);
  });

  it("puts the model of a library panel into its linked panel, and gives the library panel", () => {
    expect(panels[2]).toEqual({
      id: "3",
      type: "stat",
      title: "Errors",
      gridPos: { x: 18, y: 0, w: 6, h: 8 },
      query: { lang: "promql", text: 'sum(rate(http_server_errors_total{service="$service"}[5m]))' },
      options: { unit: "reqps", reduce: "mean", graph: false, thresholds: [{ value: 1, level: "bad" }] },
      libraryPanel: { uid: "lib-errors", name: "Errors of each service" },
    });
    expect(read.library).toEqual([
      {
        uid: "lib-errors",
        name: "Errors of each service",
        version: 1,
        model: { type: "stat", title: "Errors", query: panels[2]?.query, options: panels[2]?.options },
      },
    ]);
  });

  it("tells each part that it does not keep", () => {
    const report = read.report.join("\n");
    expect(report).toContain('The variable "ds" of the type "datasource" does not import');
    expect(report).toContain('The panel "Old graph" of the type "graph" is a Time series panel');
    expect(report).toContain("$__rate_interval is 5m");
    expect(report).toContain('The panel "Old graph" has 2 queries. Only the first query imports.');
    expect(report).toContain('The panel "News" has the type "news"');
    expect(report).not.toContain("annotation");
  });

  it("gives the same panels again: import, then export, then import", () => {
    const again = imported(json(toGrafana(read.dashboard, { uid: read.uid, tags: read.tags, range: read.range, library: read.library })));
    expect(again.dashboard).toEqual(read.dashboard);
    expect(again.library).toEqual(read.library);
    expect(again.range).toBe("6h");
  });

  it("gives the same Grafana panels: import, then export", () => {
    const model = toGrafana(read.dashboard, { library: read.library });
    const out = model["panels"] as Record<string, unknown>[];
    const delay = GRAFANA_FILE.panels[0] as Record<string, unknown>;
    expect(out[0]).toMatchObject({ id: 1, type: "timeseries", title: delay["title"], gridPos: delay["gridPos"], targets: [{ expr: (delay["targets"] as { expr: string }[])[0]?.expr }], fieldConfig: { defaults: { unit: "s" } } });
    expect(out[1]).toMatchObject({ fieldConfig: { defaults: { min: 0, max: 1, thresholds: { steps: [{ color: "green", value: null }, { color: "orange", value: 0.4 }, { color: "red", value: 0.6 }] } } } });
    expect(out[2]).toMatchObject({ libraryPanel: { uid: "lib-errors" } });
    expect(model["__elements"]).toMatchObject({ "lib-errors": { kind: 1, model: { type: "stat", targets: [{ expr: 'sum(rate(http_server_errors_total{service="$service"}[5m]))' }] } } });
  });

  it("reads the answer of the HTTP API of Grafana, and refuses a file that is not a dashboard", () => {
    expect(imported({ dashboard: GRAFANA_FILE, meta: { slug: "x" } }).dashboard.title).toBe("Node.js runtime");
    expect(fromGrafana([1, 2])).toEqual({ problem: expect.stringContaining("not a JSON object") });
    expect(fromGrafana({ title: "x" })).toEqual({ problem: expect.stringContaining("no list of panels") });
    expect(fromGrafana({ rows: [] })).toEqual({ problem: expect.stringContaining("old form with rows") });
  });

  it("reports a library panel with no model, and a base threshold that is not OK", () => {
    const read = imported({
      panels: [
        { id: 1, gridPos: { x: 0, y: 0, w: 6, h: 4 }, libraryPanel: { uid: "gone", name: "Gone" } },
        { id: 2, type: "stat", gridPos: { x: 6, y: 0, w: 6, h: 4 }, targets: [{ expr: "up" }], fieldConfig: { defaults: { thresholds: { steps: [{ color: "red", value: null }, { color: "green", value: 1 }] } } } },
      ],
    });
    expect(read.report.join("\n")).toContain('Panel 1 is a library panel with no model in the file');
    expect(read.dashboard.panels).toHaveLength(1);
    expect(read.dashboard.panels[0]).toMatchObject({ options: { thresholds: [{ value: -Number.MAX_VALUE, level: "bad" }, { value: 1, level: "ok" }] } });
  });
});

describe("the query of Grafana", () => {
  it("changes the variables of Grafana into the variables of a panel", () => {
    expect(queryOfGrafana("rate(x[$__rate_interval]) + rate(y[${__interval}])")).toEqual({ text: "rate(x[5m]) + rate(y[5m])", changed: ["$__rate_interval is 5m", "${__interval} is 5m"] });
    expect(queryOfGrafana('up{a="${a:regex}", b="[[b]]", c="$c"}').text).toBe('up{a="${a}", b="${b}", c="$c"}');
    expect(queryOfGrafana("up").changed).toEqual([]);
  });
});
