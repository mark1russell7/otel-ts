/**
 * The tests of the rows of the two list panels: the states, the order, the name and the limit of an alert list, and the
 * search, the tags, the star and the folder of a dashboard list. The options of each panel type also pass their own
 * JSON Schema: the defaults and the sample panels.
 */
import { isOk } from "@mark1russell7/optional";
import { schemaChecker } from "@mark1russell7/optional/schema";
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ALERT_STATES, isFiring, readAlerts, stateRank, type AlertRuleRow } from "./alerts.ts";
import { allPanels, panelAnswer, panelRequest, readDashboard, type DashboardPanel } from "./dashboard.ts";
import { alertRows, dashboardRows, readDashboards } from "./list-panels.ts";
import { ALERT_ORDERS, ALERT_SHOWS, PANEL_TYPES, panelType } from "./panel-types.ts";
import { sampleAlerts } from "./sample-alerts.ts";
import { sampleDashboard, sampleDashboards } from "./sample-dashboard.ts";

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const CALL = { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01", panel: "boards" };

/** The rules of a sink, each with up to four instances of any state */
const rulesArb: fc.Arbitrary<readonly AlertRuleRow[]> = fc
  .array(
    fc.record({
      title: fc.constantFrom("Errors of checkout", "The queue is deep", "Search is slow"),
      instances: fc.array(fc.record({ state: fc.constantFrom(...ALERT_STATES), sinceMs: fc.integer({ min: 0, max: NOW }) }), { maxLength: 4 }),
    }),
    { maxLength: 6 },
  )
  .map((rules) =>
    readAlerts({ rules: rules.map((rule, i) => ({ rule: { id: `r${i}`, title: rule.title }, instances: rule.instances.map((one, k) => ({ instance: `r${i}-${k}`, labels: {}, ...one })) })) })!.rules,
  );

describe("the rows of an alert list", () => {
  it("keeps the states of the option show, in the order of the option order, up to the limit", () => {
    fc.assert(
      fc.property(rulesArb, fc.constantFrom(...ALERT_SHOWS), fc.constantFrom(...ALERT_ORDERS), fc.integer({ min: 1, max: 8 }), (rules, show, order, limit) => {
        const kept = rules.flatMap((rule) => rule.instances).filter((one) => show === "all" || isFiring(one.state) || (show === "active" && one.state === "pending"));
        const { rows, more } = alertRows(rules, { show, order, limit });
        expect(rows.length).toBe(Math.min(limit, kept.length));
        expect(rows.length + more).toBe(kept.length);
        const ids = new Set(kept.map((one) => one.instance));
        for (const row of rows) expect(ids.has(row.instance.instance)).toBe(true);
        for (const [i, row] of rows.entries()) {
          const next = rows[i + 1];
          if (next === undefined) continue;
          if (order === "severity") expect(stateRank(row.instance.state)).toBeLessThanOrEqual(stateRank(next.instance.state));
          if (order === "newest") expect(row.instance.sinceMs).toBeGreaterThanOrEqual(next.instance.sinceMs);
          if (order === "name") expect(row.rule.title.localeCompare(next.rule.title, "en")).toBeLessThanOrEqual(0);
        }
      }),
      { seed: seedOf("otel-sink-ui alert list"), numRuns: 200 },
    );
  });

  it("keeps the rules with the name in their title, and reads a bad option as its default", () => {
    const { rules } = readAlerts(sampleAlerts(NOW))!;
    const words = (options: Record<string, unknown>): string[] => alertRows(rules, options).rows.map((row) => `${row.rule.id} ${row.instance.state}`);
    expect(words({})).toEqual(["checkout-errors alerting", "queue-deep pending"]);
    expect(words({ show: "firing" })).toEqual(["checkout-errors alerting"]);
    expect(words({ show: "all", name: "QUEUE" })).toEqual(["queue-deep pending", "queue-deep normal"]);
    expect(words({ show: "nope", order: 7, limit: 0 })).toEqual(["checkout-errors alerting"]);
  });

  it("reads the route alerts with no query", () => {
    const panel: DashboardPanel = { id: "a", type: "alertlist", title: "", gridPos: { x: 0, y: 0, w: 6, h: 4 }, options: {} };
    const request = panelRequest(panel, { fromMs: 0, toMs: NOW }, {});
    expect(request).toEqual({ route: "alerts", params: {} });
    expect(panelAnswer("alertlist", request, sampleAlerts(NOW))).toMatchObject({ kind: "alerts", rules: [{ id: "checkout-errors" }, { id: "queue-deep" }, { id: "slow-search" }] });
    expect(panelAnswer("alertlist", request, { rules: [{ rule: {} }] })).toEqual({ kind: "alerts", rules: [], unread: 1 });
    // An answer with no list of rules is a problem, and not a panel with no alert.
    expect(() => panelAnswer("alertlist", request, {})).toThrow("no list of alert rules");
    expect(panelRequest({ ...panel, type: "dashlist" }, { fromMs: 0, toMs: NOW }, {})).toBeUndefined();
  });
});

describe("the rows of a dashboard list", () => {
  it("keeps the dashboards of the search, the tags, the star and the folder, the starred ones first", async () => {
    const read = await readDashboards(sampleDashboards(), CALL);
    const uids = (options: Record<string, unknown>): string[] => dashboardRows(read, options).rows.map((card) => card.uid);
    expect(uids({})).toEqual(["runtime", "checkout", "postgres"]);
    expect(uids({ search: "check" })).toEqual(["checkout"]);
    expect(uids({ tags: ["db"] })).toEqual(["postgres"]);
    expect(uids({ starred: true })).toEqual(["runtime"]);
    expect(uids({ folder: "ops" })).toEqual(["runtime", "postgres"]);
    expect(dashboardRows(read, { limit: 1 })).toMatchObject({ rows: [{ uid: "runtime" }], more: 2 });
  });

  it("gives one trace context to the calls of one read, and skips a card with no uid", async () => {
    const calls: unknown[] = [];
    const read = await readDashboards({ list: async (call) => (calls.push(call), [{ uid: "a" }, { title: "none" }, 3]), folders: async (call) => (calls.push(call), []) }, CALL);
    expect(read.cards.map((card) => card.uid)).toEqual(["a"]);
    expect(calls).toEqual([CALL, CALL]);
  });
});

describe("the JSON Schema of the options", () => {
  /** This function gives the problems of options against the schema of a panel type. */
  const problems = (id: DashboardPanel["type"], options: unknown): readonly string[] => {
    const checker = schemaChecker(panelType(id).options);
    if (!isOk(checker)) return checker.error.map((one) => one.problem);
    const read = checker.value(options);
    return isOk(read) ? [] : read.error.map((one) => `${one.pointer} ${one.keyword}`);
  };

  it.each(PANEL_TYPES.map((type) => [type.id, type.defaults] as const))("takes the default options of %s, and refuses a stray one", (id, defaults) => {
    expect(problems(id, defaults)).toEqual([]);
    expect(problems(id, { ...defaults, stray: 1 })).not.toEqual([]);
  });

  it("takes the options of each sample panel", () => {
    for (const panel of allPanels(readDashboard(sampleDashboard()).dashboard)) {
      // The legend and the tooltip are options of the panel editor, not of one panel type.
      const { legend: _legend, tooltip: _tooltip, ...options } = panel.options;
      expect(problems(panel.type, options), panel.id).toEqual([]);
    }
  });
});
