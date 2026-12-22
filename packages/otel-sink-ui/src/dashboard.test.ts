import { fakeClock } from "@mark1russell7/algebra/clock";
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  allPanels,
  changeType,
  dashboardOfSections,
  GRID_COLUMNS,
  isRow,
  newTraceparent,
  panelAnswer,
  panelFailure,
  panelRequest,
  placePanels,
  readDashboard,
  sectionsOf,
  startDashboardRefresh,
  toggleRow,
  traceIdsOf,
  withVariables,
  type Dashboard,
  type DashboardPanel,
} from "./dashboard.ts";
import { optionNames, PANEL_TYPE_IDS, PANEL_TYPES, type PanelTypeId } from "./panel-types.ts";
import { sampleDashboard } from "./sample-dashboard.ts";

const RANGE = { fromMs: 1_000_000, toMs: 4_600_000 };

/** A panel of any type at any place, with options of any kind */
const panelArb = (id: string): fc.Arbitrary<Record<string, unknown>> =>
  fc.record({
    id: fc.constant(id),
    type: fc.constantFrom(...PANEL_TYPE_IDS),
    title: fc.string({ maxLength: 12 }),
    gridPos: fc.record({ x: fc.integer({ min: -4, max: 30 }), y: fc.integer({ min: 0, max: 40 }), w: fc.integer({ min: -2, max: 30 }), h: fc.integer({ min: 0, max: 12 }) }),
    query: fc.option(fc.record({ lang: fc.constantFrom("promql", "logql"), text: fc.string({ maxLength: 20 }) }), { nil: undefined }),
    options: fc.dictionary(fc.constantFrom("unit", "reduce", "min", "max", "fill", "limit", "content", "stray"), fc.oneof(fc.integer(), fc.string({ maxLength: 6 }), fc.boolean())),
  });

/** A dashboard of panels and rows, some rows folded */
const dashboardArb: fc.Arbitrary<Record<string, unknown>> = fc
  .array(
    fc.oneof(
      { weight: 4, arbitrary: fc.constant("panel" as const) },
      { weight: 1, arbitrary: fc.constant("row" as const) },
    ),
    { maxLength: 24 },
  )
  .chain((kinds) =>
    fc
      .tuple(
        ...kinds.map((kind, i) =>
          kind === "panel"
            ? panelArb(`p${i}`)
            : fc.record({
                type: fc.constant("row"),
                id: fc.constant(`r${i}`),
                title: fc.string({ maxLength: 8 }),
                y: fc.integer({ min: 0, max: 40 }),
                collapsed: fc.boolean(),
                panels: fc.array(fc.integer({ min: 0, max: 99 }), { maxLength: 3 }).chain((ids) => fc.tuple(...ids.map((n) => panelArb(`r${i}p${n}`)))),
              }),
        ),
      )
      .map((panels) => ({ title: "Test", panels })),
  );

/** The cells of the grid that a panel covers */
const cellsOf = (panel: DashboardPanel): string[] => {
  const cells: string[] = [];
  for (let x = panel.gridPos.x; x < panel.gridPos.x + panel.gridPos.w; x += 1) for (let y = panel.gridPos.y; y < panel.gridPos.y + panel.gridPos.h; y += 1) cells.push(`${x},${y}`);
  return cells;
};

/** The dashboard in its normal form: each part after the part before it, with no overlap */
const normal = (dashboard: Dashboard): Dashboard => dashboardOfSections(dashboard, sectionsOf(dashboard));

describe("the dashboard model", () => {
  it("reads each panel of any value into the bounds of the grid, with a unique id", () => {
    fc.assert(
      fc.property(dashboardArb, (value) => {
        const { dashboard } = readDashboard(value);
        const panels = allPanels(dashboard);
        for (const panel of panels) {
          expect(panel.gridPos.x).toBeGreaterThanOrEqual(0);
          expect(panel.gridPos.w).toBeGreaterThanOrEqual(1);
          expect(panel.gridPos.x + panel.gridPos.w).toBeLessThanOrEqual(GRID_COLUMNS);
          expect(panel.gridPos.h).toBeGreaterThanOrEqual(1);
        }
        const ids = dashboard.panels.flatMap((item) => (isRow(item) ? [item.id, ...item.panels.map((p) => p.id)] : [item.id]));
        expect(new Set(ids).size).toBe(ids.length);
      }),
      { seed: seedOf("otel-sink-ui dashboard read"), numRuns: 200 },
    );
  });

  it("places the panels of each part with no overlap, and keeps each panel", () => {
    fc.assert(
      fc.property(dashboardArb, (value) => {
        const { dashboard } = readDashboard(value);
        const sections = sectionsOf(dashboard);
        expect(sections.flatMap((s) => s.panels.map((p) => p.id)).sort()).toEqual(allPanels(dashboard).map((p) => p.id).sort());
        for (const section of sections) {
          const cells = section.panels.flatMap(cellsOf);
          expect(new Set(cells).size).toBe(cells.length);
          for (const panel of section.panels) expect(panel.gridPos.y + panel.gridPos.h).toBeLessThanOrEqual(section.height);
        }
      }),
      { seed: seedOf("otel-sink-ui dashboard place"), numRuns: 200 },
    );
  });

  it("moves a panel down only, never up past its place", () => {
    fc.assert(
      fc.property(fc.array(panelArb("p"), { minLength: 1, maxLength: 12 }), (values) => {
        const panels = readDashboard({ panels: values }).dashboard.panels as DashboardPanel[];
        const top = Math.min(...panels.map((p) => p.gridPos.y));
        const placed = placePanels(panels);
        for (const one of placed) {
          const before = panels.find((p) => p.id === one.id);
          expect(one.gridPos.y).toBeGreaterThanOrEqual((before?.gridPos.y ?? 0) - top);
          expect(one.gridPos.x).toBe(before?.gridPos.x);
        }
      }),
      { seed: seedOf("otel-sink-ui dashboard down"), numRuns: 200 },
    );
  });

  it("gives the same dashboard after a fold and an open of a row", () => {
    fc.assert(
      fc.property(dashboardArb, (value) => {
        const dashboard = normal(readDashboard(value).dashboard);
        for (const row of dashboard.panels.filter(isRow)) {
          const once = toggleRow(dashboard, row.id);
          const folded = once.panels.find((item) => item.id === row.id);
          expect(folded !== undefined && isRow(folded) && folded.collapsed).toBe(!row.collapsed);
          expect(allPanels(once).map((p) => p.id).sort()).toEqual(allPanels(dashboard).map((p) => p.id).sort());
          expect(toggleRow(once, row.id)).toEqual(dashboard);
        }
      }),
      { seed: seedOf("otel-sink-ui dashboard fold"), numRuns: 200 },
    );
  });

  it("keeps the id, title, place and the options of the new type at a change of type", () => {
    fc.assert(
      fc.property(panelArb("p"), fc.constantFrom(...PANEL_TYPE_IDS), (value, type) => {
        const [panel] = readDashboard({ panels: [value] }).dashboard.panels as DashboardPanel[];
        if (panel === undefined) return;
        const next = changeType(panel, type);
        expect(next).toMatchObject({ id: panel.id, title: panel.title, gridPos: panel.gridPos, type });
        const names = new Set(optionNames(type));
        for (const name of Object.keys(next.options)) expect(names.has(name)).toBe(true);
        const record = PANEL_TYPES.find((t) => t.id === type);
        for (const name of Object.keys(record?.defaults ?? {})) expect(Object.hasOwn(next.options, name)).toBe(true);
        if (record?.data !== "series" && record?.data !== "logs") expect(next.query).toBeUndefined();
        else expect(next.query).toEqual(panel.query);
      }),
      { seed: seedOf("otel-sink-ui dashboard type"), numRuns: 300 },
    );
  });

  it("reads the sample dashboard with no problem, and with one panel of each type", () => {
    const { dashboard, problems } = readDashboard(sampleDashboard());
    expect(problems).toEqual([]);
    expect(new Set(allPanels(dashboard).map((p) => p.type))).toEqual(new Set(PANEL_TYPE_IDS));
  });

  it("gives the problem of each part that it skips", () => {
    const { dashboard, problems } = readDashboard({ panels: [{ type: "nope" }, 3, { type: "row", panels: [{ type: "gauge2" }] }, { type: "stat", id: 7 }] });
    expect(problems).toEqual(['panel 1 has the type "nope", which is not in the catalog', "panel 2 is not an object", 'row 3: panel 1 has the type "gauge2", which is not in the catalog']);
    expect(dashboard.panels.map((p) => p.id)).toEqual(["row-3", "7"]);
  });
});

describe("the request of a panel", () => {
  const panel = (type: PanelTypeId, query?: DashboardPanel["query"], options: Record<string, unknown> = {}): DashboardPanel => ({ id: "a", type, title: "", gridPos: { x: 0, y: 0, w: 6, h: 4 }, query, options });

  it("puts the variables into the query, and keeps a name with no value", () => {
    expect(withVariables('up{service="$service", x="${x}", y="$none"}', { service: "api", x: "1" })).toBe('up{service="api", x="1", y="$none"}');
    expect(panelRequest(panel("stat", { lang: "promql", text: 'up{service="$service"}' }), RANGE, { service: "api" })).toEqual({
      route: "promql",
      params: { query: 'up{service="api"}', since: 1_000_000, until: 4_600_000, limit: 100 },
    });
  });

  it("gives the route of each kind of data", () => {
    expect(panelRequest(panel("logs", { lang: "logql", text: "{a=\"b\"}" }, { limit: 30 }), RANGE, {})?.route).toBe("logql");
    expect(panelRequest(panel("traces", undefined, { minMs: 500, failed: true }), RANGE, { service: "api" })).toEqual({
      route: "traces",
      params: { since: 1_000_000, until: 4_600_000, limit: 20, service: "api", minMs: 500, status: 2 },
    });
    expect(panelRequest(panel("flamegraph"), RANGE, {})?.route).toBe("flame");
    // The option `profile` selects the kind. An unknown kind gives the CPU.
    for (const [profile, type, unit] of [[undefined, "cpu", "nanoseconds"], ["cpu", "cpu", "nanoseconds"], ["alloc", "alloc_space", "bytes"], ["inuse", "inuse_space", "bytes"], ["nope", "cpu", "nanoseconds"]] as const) {
      expect(panelRequest(panel("flamegraph", undefined, profile === undefined ? {} : { profile }), RANGE, { service: "api" })?.params).toMatchObject({ service: "api", type, unit });
    }
    expect(panelRequest(panel("text"), RANGE, {})).toBeUndefined();
    expect(panelRequest(panel("timeseries", { lang: "promql", text: "  " }), RANGE, {})).toBeUndefined();
  });

  it("runs the TraceQL query of a traces panel on the route traceql, and decodes its traces", () => {
    const traces = panel("traces", { lang: "traceql", text: '{ resource.service.name = "$service" }' }, { limit: 5 });
    const request = panelRequest(traces, RANGE, { service: "api" });
    expect(request).toEqual({ route: "traceql", params: { query: '{ resource.service.name = "api" }', since: 1_000_000, until: 4_600_000, limit: 5, spans: 3, service: "api" } });
    const answer = panelAnswer("traces", request, { traces: [{ traceId: "t1", service: "api", name: "GET /", startMs: 1, durationMs: 9, spans: 2, failed: 0, spanSet: [], matched: 1 }] });
    expect(answer.kind === "traces" ? answer.rows.length : -1).toBe(1);
    expect(() => panelAnswer("traces", request, { nope: 1 })).toThrow(/not a TraceQL answer/);
    // A series panel does not run a TraceQL query, and a change to a traces panel keeps it.
    expect(panelRequest(panel("stat", { lang: "traceql", text: "{ }" }), RANGE, {})).toBeUndefined();
    expect(changeType(panel("table", { lang: "traceql", text: "{ }" }), "traces").query).toEqual({ lang: "traceql", text: "{ }" });
  });

  it("reads the field config and the transformations of a panel, and gives the problem of a skipped transformation", () => {
    const { dashboard, problems } = readDashboard({
      panels: [{ id: "t", type: "table", title: "", fieldConfig: { defaults: { unit: "ms" }, overrides: [] }, transformations: [{ id: "limit", options: { count: 3 } }, { id: "nope", options: {} }] }],
    });
    expect(problems).toEqual(['panel 1: transformation 2 has the id "nope", which is not in the list']);
    expect(dashboard.panels[0]).toMatchObject({ fieldConfig: { defaults: { unit: "ms" }, overrides: [] }, transformations: [{ id: "limit", options: { count: 3 } }] });
    const again = readDashboard(JSON.parse(JSON.stringify(dashboard)) as unknown);
    expect(again).toEqual({ dashboard, problems: [] });
  });

  it("refuses an answer of the wrong kind with the fix in its words", () => {
    const request = { route: "logql" as const, params: {} };
    expect(() => panelAnswer("timeseries", request, { kind: "logs", records: [] })).toThrow(/needs a metric query/);
    expect(() => panelAnswer("logs", request, { kind: "series", series: [] })).toThrow(/needs a log query/);
    expect(panelAnswer("stat", { route: "promql", params: {} }, { kind: "series", stepMs: 0, series: [] })).toMatchObject({ kind: "series" });
  });
});

describe("the trace context of a call", () => {
  it("makes a valid traceparent of a sampled root span, never of only zeros", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 24, maxLength: 24 }), fc.boolean(), (bytes, zeros) => {
        let at = 0;
        const random = (into: Uint8Array): Uint8Array => {
          for (let i = 0; i < into.length; i += 1) into[i] = zeros ? 0 : (bytes[at++] ?? 0);
          return into;
        };
        const text = newTraceparent(random);
        expect(text).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
        const ids = traceIdsOf(text);
        expect(ids?.traceId).not.toBe("0".repeat(32));
        expect(ids?.spanId).not.toBe("0".repeat(16));
      }),
      { seed: seedOf("otel-sink-ui traceparent"), numRuns: 200 },
    );
  });

  it("gives a failure record with the trace of the call, not a plain error", () => {
    const panel: DashboardPanel = { id: "p", type: "stat", title: "Calls", gridPos: { x: 0, y: 0, w: 4, h: 4 }, options: {} };
    const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    const failure = panelFailure(panel, { route: "promql", params: {} }, { traceparent, panel: "p" }, { problems: ["bad query"], position: 4 }, 5);
    expect(failure).toEqual({
      kind: "panel-failure",
      panel: "p",
      title: "Calls",
      type: "stat",
      stage: "read",
      route: "promql",
      message: "bad query",
      position: 4,
      traceId: "0af7651916cd43dd8448eb211c80319c",
      spanId: "b7ad6b7169203331",
      atMs: 5,
    });
  });

  it("gives a draw failure record with no route and no trace for a panel with no query", () => {
    const panel: DashboardPanel = { id: "t", type: "text", title: "Notes", gridPos: { x: 0, y: 0, w: 4, h: 4 }, options: {} };
    expect(panelFailure(panel, undefined, undefined, new Error("the draw broke"), 7, "draw")).toEqual(
      expect.objectContaining({ panel: "t", stage: "draw", route: undefined, message: "the draw broke", traceId: "", spanId: "", atMs: 7 }),
    );
  });
});

describe("the auto refresh", () => {
  it("refreshes each period, skips a tick while a load runs, and pauses while the page is hidden", () => {
    const clock = fakeClock(0);
    let busy = false;
    let hidden = false;
    let refreshes = 0;
    const refresh = startDashboardRefresh({ everyMs: 5000, clock, busy: () => busy, hidden: () => hidden, refresh: () => (refreshes += 1) });
    clock.tick(5000);
    expect(refreshes).toBe(1);
    busy = true;
    clock.tick(5000);
    expect(refreshes).toBe(1);
    busy = false;
    clock.tick(5000);
    expect(refreshes).toBe(2);
    hidden = true;
    clock.tick(5000);
    clock.tick(50_000);
    expect(refreshes).toBe(2);
    expect(clock.pending).toBe(0);
    refresh.shown();
    expect(refreshes).toBe(2);
    hidden = false;
    refresh.shown();
    expect(refreshes).toBe(3);
    refresh.shown();
    expect(refreshes).toBe(3);
    clock.tick(5000);
    expect(refreshes).toBe(4);
    expect(refresh.counts()).toEqual({ refreshes: 4, busy: 1, hidden: 1 });
    refresh.stop();
    clock.tick(50_000);
    expect(refreshes).toBe(4);
    expect(clock.pending).toBe(0);
  });
});
