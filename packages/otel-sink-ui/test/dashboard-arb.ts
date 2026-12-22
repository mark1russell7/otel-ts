/**
 * The generators of the property tests of the dashboards: a panel of each panel type with good options and an optional
 * link to a library panel, rows that fold and dashboards with variables and an auto refresh. Each id is a number, as in the JSON model of Grafana.
 */
import fc from "fast-check";
import { readDashboard, type Dashboard } from "../src/dashboard.ts";
import { ALERT_ORDERS, ALERT_SHOWS, LEVELS, PANEL_TYPE_IDS, REDUCERS, type PanelTypeId } from "../src/panel-types.ts";

const UNITS = ["s", "ms", "bytes", "percentunit", "reqps"] as const;
const num = fc.integer({ min: -100_000, max: 100_000 }).map((n) => n / 100);
const thresholds = fc.array(fc.record({ value: num, level: fc.constantFrom(...LEVELS) }), { minLength: 1, maxLength: 4 });
const mappings = fc
  .uniqueArray(num, { minLength: 1, maxLength: 4 })
  .chain((values) => fc.tuple(...values.map((value) => fc.record({ value: fc.constant(value), text: fc.string({ minLength: 1, maxLength: 8 }), level: fc.option(fc.constantFrom(...LEVELS), { nil: undefined }) }))))
  .map((list) => list.map(({ level, ...rest }) => (level === undefined ? rest : { ...rest, level })));

/** The generators of the options of each panel type. Each option is optional. */
const OPTIONS: Readonly<Record<PanelTypeId, Readonly<Record<string, fc.Arbitrary<unknown>>>>> = {
  timeseries: { unit: fc.constantFrom(...UNITS), fill: fc.integer({ min: 0, max: 100 }) },
  barchart: { unit: fc.constantFrom(...UNITS), stacked: fc.boolean() },
  stat: { unit: fc.constantFrom(...UNITS), reduce: fc.constantFrom(...REDUCERS), thresholds, mappings, graph: fc.boolean() },
  gauge: { unit: fc.constantFrom(...UNITS), reduce: fc.constantFrom(...REDUCERS), thresholds, min: num, max: num },
  bargauge: { unit: fc.constantFrom(...UNITS), reduce: fc.constantFrom(...REDUCERS), thresholds, min: num, orientation: fc.constantFrom("horizontal", "vertical"), mode: fc.constantFrom("basic", "gradient", "lcd") },
  table: { unit: fc.constantFrom(...UNITS), reduce: fc.constantFrom(...REDUCERS), sort: fc.constantFrom("value", "name") },
  piechart: { unit: fc.constantFrom(...UNITS), reduce: fc.constantFrom(...REDUCERS), donut: fc.boolean() },
  "state-timeline": { unit: fc.constantFrom(...UNITS), thresholds, mappings },
  "status-history": { thresholds, mappings, columns: fc.integer({ min: 2, max: 120 }) },
  heatmap: { unit: fc.constantFrom(...UNITS), columns: fc.integer({ min: 2, max: 240 }) },
  histogram: { unit: fc.constantFrom(...UNITS), bins: fc.integer({ min: 2, max: 100 }) },
  xychart: { unit: fc.constantFrom(...UNITS), xUnit: fc.constantFrom(...UNITS) },
  nodeGraph: { reduce: fc.constantFrom(...REDUCERS), source: fc.constantFrom("client", "service"), target: fc.constantFrom("server", "peer") },
  logs: { limit: fc.integer({ min: 1, max: 1000 }), wrap: fc.boolean(), time: fc.boolean() },
  traces: { limit: fc.integer({ min: 1, max: 1000 }), name: fc.stringMatching(/^[a-z][a-z /]{0,10}\*?$/), minMs: fc.integer({ min: 0, max: 60_000 }), failed: fc.boolean() },
  flamegraph: {},
  alertlist: { limit: fc.integer({ min: 1, max: 1000 }), show: fc.constantFrom(...ALERT_SHOWS), order: fc.constantFrom(...ALERT_ORDERS), name: fc.string({ maxLength: 8 }) },
  // A switch that is off is the same as no switch, so the import gives no `starred: false`.
  dashlist: { limit: fc.integer({ min: 1, max: 1000 }), starred: fc.constant(true), search: fc.string({ maxLength: 8 }), tags: fc.array(fc.stringMatching(/^[a-z]{1,6}$/), { maxLength: 3 }), folder: fc.stringMatching(/^[a-z]{0,6}$/) },
  text: { content: fc.string({ maxLength: 40 }), mode: fc.constantFrom("markdown", "plain") },
};

const DATA: Readonly<Partial<Record<PanelTypeId, "series" | "logs">>> = Object.fromEntries(
  PANEL_TYPE_IDS.filter((id) => !["logs", "traces", "flamegraph", "alertlist", "dashlist", "text"].includes(id)).map((id) => [id, "series" as const]),
);

/**
 * The link to a library panel. It is made one time: a build of `fc.stringMatching` takes about 1 ms, and a build in the
 * `chain` of each panel made the property tests of the dashboards slow.
 */
const libraryPanelArb = fc.record({ uid: fc.stringMatching(/^lib-[a-z0-9]{1,6}$/), name: fc.string({ minLength: 1, maxLength: 10 }) });

/** A panel of any type at a good place, with a query of its data, good options and a link to a library panel or none. Its id is set later. */
const panelArb: fc.Arbitrary<Record<string, unknown>> = fc.constantFrom(...PANEL_TYPE_IDS).chain((type) =>
  fc
    .record(
      {
        type: fc.constant(type),
        title: fc.string({ maxLength: 12 }),
        description: fc.string({ maxLength: 12 }),
        gridPos: fc.integer({ min: 1, max: 24 }).chain((w) => fc.record({ x: fc.integer({ min: 0, max: 24 - w }), y: fc.integer({ min: 0, max: 40 }), w: fc.constant(w), h: fc.integer({ min: 1, max: 12 }) })),
        query:
          type === "logs"
            ? fc.record({ lang: fc.constant("logql"), text: fc.constantFrom('{service="api"}', '{service=~"$service"} |= "error"') })
            : DATA[type] === "series"
              ? fc.oneof(
                  fc.record({ lang: fc.constant("promql"), text: fc.constantFrom("up", 'rate(http_server_requests_total{service="${service}"}[5m])', "") }),
                  fc.record({ lang: fc.constant("logql"), text: fc.constant('count_over_time({service="api"}[1m])') }),
                )
              : fc.constant(undefined),
        options: fc.record(OPTIONS[type] as Record<string, fc.Arbitrary<unknown>>, { requiredKeys: [] }),
        libraryPanel: libraryPanelArb,
      },
      { requiredKeys: ["type", "title", "gridPos", "options"] },
    )
    .map((panel) => (panel["query"] === undefined ? Object.fromEntries(Object.entries(panel).filter(([key]) => key !== "query")) : panel)),
);

/** A row with its panels. An open row keeps none: its panels follow it. */
const rowArb = fc.record({ title: fc.string({ maxLength: 10 }), y: fc.integer({ min: 0, max: 80 }), collapsed: fc.boolean(), panels: fc.array(panelArb, { maxLength: 3 }) });

/** A dashboard, read by `readDashboard`, with an id of digits on each item */
export const dashboardArb: fc.Arbitrary<Dashboard> = fc
  .record({
    title: fc.string({ maxLength: 16 }),
    items: fc.array(fc.oneof({ weight: 4, arbitrary: panelArb }, { weight: 1, arbitrary: rowArb.map((row) => ({ type: "row", ...row })) }), { maxLength: 8 }),
    variables: fc.dictionary(fc.stringMatching(/^[a-z]\w{0,6}$/), fc.stringMatching(/^[\w.-]{0,8}$/), { maxKeys: 3 }),
    refreshMs: fc.constantFrom(0, 1500, 5000, 30_000, 60_000, 3_600_000),
  })
  .map(({ title, items, variables, refreshMs }) => {
    let next = 1;
    const withId = (item: Record<string, unknown>): Record<string, unknown> => ({ ...item, id: String(next++) });
    const panels = items.map((item) => {
      if (item["type"] !== "row") return withId(item);
      const row = withId(item);
      return { ...row, panels: row["collapsed"] === true ? (item["panels"] as Record<string, unknown>[]).map(withId) : [] };
    });
    return readDashboard({ title, panels, variables, refreshMs }).dashboard;
  });
