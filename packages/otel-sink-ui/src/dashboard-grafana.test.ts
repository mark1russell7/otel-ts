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
import { GRAFANA_FILE } from "../test/grafana-file.ts";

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

describe("the list panels of Grafana", () => {
  it("writes the options of the alert list and of the dashboard list with the names of Grafana", () => {
    const { dashboard } = readDashboard({
      panels: [
        { id: 1, type: "alertlist", options: { limit: 5, show: "active", order: "newest", name: "queue" } },
        { id: 2, type: "dashlist", options: { limit: 7, search: "node", starred: true, tags: ["db"], folder: "ops" } },
      ],
    });
    const panels = toGrafana(dashboard)["panels"] as Record<string, unknown>[];
    expect(panels[0]).toMatchObject({ type: "alertlist", options: { maxItems: 5, alertName: "queue", sortOrder: 5, stateFilter: { firing: true, error: true, noData: true, pending: true, normal: false } } });
    expect(panels[1]).toMatchObject({ type: "dashlist", options: { maxItems: 7, query: "node", showStarred: true, showSearch: false, tags: ["db"], folderUID: "ops" } });
    for (const panel of panels) expect(panel).not.toHaveProperty("targets");
  });

  it("reads the alert list of a Grafana file", () => {
    const read = imported({ title: "T", panels: [{ id: 4, type: "alertlist", title: "A", gridPos: { x: 0, y: 0, w: 8, h: 8 }, options: { maxItems: 20, sortOrder: 1, stateFilter: { firing: true, pending: false, normal: false }, viewMode: "list" } }] });
    expect(allPanels(read.dashboard)).toMatchObject([{ type: "alertlist", options: { limit: 20, order: "name", show: "firing" } }]);
  });
});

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

describe("the kind of profile of a flame graph panel", () => {
  const flame = (options: Record<string, unknown>): Dashboard => ({ title: "T", refreshMs: 0, variables: {}, panels: [{ id: "1", type: "flamegraph", title: "F", gridPos: { x: 0, y: 0, w: 12, h: 8 }, options }] });
  const targetsOf = (model: Record<string, unknown>): Record<string, unknown>[] => (model["panels"] as { targets: Record<string, unknown>[] }[])[0]?.targets ?? [];

  it("is the profile type of the query in Grafana, and comes back", () => {
    for (const [profile, typeId] of [["cpu", "process_cpu:cpu:nanoseconds:cpu:nanoseconds"], ["alloc", "memory:alloc_space:bytes:space:bytes"], ["inuse", "memory:inuse_space:bytes:space:bytes"]] as const) {
      const model = json(toGrafana(flame({ profile })));
      expect(targetsOf(model)[0]).toMatchObject({ profileTypeId: typeId });
      expect(allPanels(imported(model).dashboard)[0]?.options).toEqual({ profile });
    }
    expect(allPanels(imported(json(toGrafana(flame({})))).dashboard)[0]?.options).toEqual({});
  });

  it("follows the query that a person changed in Grafana, and tells a type that the panel does not have", () => {
    const changed = (typeId: string): GrafanaImport => {
      const model = json(toGrafana(flame({ profile: "alloc" })));
      const target = targetsOf(model)[0];
      if (target !== undefined) target["profileTypeId"] = typeId;
      return imported(model);
    };
    expect(allPanels(changed("memory:inuse_space:bytes:space:bytes").dashboard)[0]?.options).toEqual({ profile: "inuse" });
    expect(allPanels(changed("process_cpu:cpu:nanoseconds:cpu:nanoseconds").dashboard)[0]?.options).toEqual({ profile: "cpu" });
    const unknown = changed("goroutine:goroutine:count:goroutine:count");
    expect(unknown.report.join("\n")).toContain('has the profile type "goroutine:goroutine:count:goroutine:count". It shows the CPU profiles.');
    expect(allPanels(unknown.dashboard)[0]?.options).toEqual({ profile: "cpu" });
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
      options: { unit: "s", fill: 10, legend: { showLegend: true } },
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
