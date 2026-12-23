import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { random, type Random } from "@mark1russell7/rigor-generators";
import { migrate } from "@mark1russell7/sqlite";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { SINK_METRICS, sinkMetrics } from "./metrics.ts";
import type { PointRow } from "./otlp.ts";
import { promql } from "./promql.ts";
import { points } from "./query.ts";
import { DEFAULT_RETENTION, HARD_LIMIT_BYTES, metricRuleOf, profileRuleOf, retentionOf, retentionProblems, type MetricRule, type RetentionRules } from "./retention.ts";
import { metricSizeKey, MIGRATIONS, openStore, type Store } from "./store.ts";

const T0 = Date.UTC(2026, 11, 1, 12);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MEMORY = "host.memory.used";

const rule = (pattern: string, maxAgeMs = 30 * DAY, maxBytes = 1024 * 1024): MetricRule => ({ pattern, maxAgeMs, maxBytes });
const withMetrics = (...rules: MetricRule[]): RetentionRules => ({ ...DEFAULT_RETENTION, metrics: rules });
const point = (timeMs: number, metric: string, value = 1): PointRow => ({ timeNs: BigInt(timeMs) * 1_000_000n, service: "api", metric, attributes: "{}", value, histogram: null });
const insert = (store: Store, ...rows: PointRow[]): void => store.insert({ points: rows });
const count = (store: Store, where = "1"): number => Number(store.db.prepare(`SELECT COUNT(*) AS n FROM points WHERE ${where}`).get()?.["n"]);
/** The metrics of the store with the rule of their rows, oldest first */
const rulesOf = (store: Store): unknown[] => store.db.prepare("SELECT metric, rule FROM points ORDER BY time_ns, metric").all().map((row) => [row["metric"], row["rule"]]);
const hasIndex = (store: Store): boolean => store.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'points_rule_time'").get() !== undefined;

/** The rows of the table `sizes` with rows, as [rows, bytes] by key */
const sizeRows = (store: Store): Record<string, [number, number]> =>
  Object.fromEntries(store.db.prepare("SELECT signal, rows, bytes FROM sizes WHERE rows <> 0 ORDER BY signal").all().map((row) => [String(row["signal"]), [Number(row["rows"]), Number(row["bytes"])]]));
/** The same counts from the rows of the points */
const tableRows = (store: Store): Record<string, [number, number]> =>
  Object.fromEntries(
    store.db
      .prepare("SELECT rule, COUNT(*) AS n, SUM(bytes) AS b FROM points GROUP BY rule")
      .all()
      .map((row): [string, [number, number]] => [row["rule"] === null ? "points" : metricSizeKey(String(row["rule"])), [Number(row["n"]), Number(row["b"])]])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

const folder = mkdtempSync(join(tmpdir(), "otel-sink-metric-rules-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("the metric rules", () => {
  it("give an exact name before a prefix, and the longest prefix, in each order of the rules", () => {
    const rules = [rule("host.*"), rule("host.memory.*"), rule(MEMORY)];
    for (const order of [rules, [...rules].reverse()]) {
      expect(metricRuleOf(order, MEMORY)?.pattern).toBe(MEMORY);
      expect(metricRuleOf(order, "host.memory.free")?.pattern).toBe("host.memory.*");
      expect(metricRuleOf(order, "host.cpu")?.pattern).toBe("host.*");
      expect(metricRuleOf(order, "requests")).toBeUndefined();
    }
  });

  it("refuse the same problems as the event rules, and count toward the hard limit", () => {
    expect(retentionProblems(withMetrics(rule("a.*"), rule("b")))).toEqual([]);
    const bad = withMetrics(rule(""), rule("a*b"), rule("c"), rule("c"), rule("d", 0), rule("e", DAY, 1.5));
    expect(retentionProblems(bad)).toEqual([
      "metrics[0]: pattern must be a name or a prefix with a last *",
      'metrics[1]: pattern "a*b" has a * that is not last',
      'metrics[3]: pattern "c" is in two rules',
      "metrics[4]: maxAgeMs must be a positive finite number",
      "metrics[5]: maxBytes must be a positive whole number",
    ]);
    expect(retentionProblems(withMetrics(rule("big", DAY, HARD_LIMIT_BYTES)))).toEqual([expect.stringMatching(/more than the hard limit/)]);
    expect(() => openStore(":memory:", { rules: bad })).toThrow(/retention rules have problems/);
    // One pattern can be in an event rule and in a metric rule: they are two lists.
    expect(retentionProblems({ ...withMetrics(rule("a.*")), events: [rule("a.*")] })).toEqual([]);
  });

  it("take their size from the default size of the profiles, so the defaults stay under the hard limit", () => {
    const signals = DEFAULT_RETENTION.spans.maxBytes + DEFAULT_RETENTION.logs.maxBytes + DEFAULT_RETENTION.points.maxBytes;
    const most = HARD_LIMIT_BYTES - signals - 1000;
    expect(profileRuleOf(withMetrics(rule("a", DAY, most))).maxBytes).toBe(1000);
  });

  it("come from a JSON text", () => {
    expect(retentionOf(JSON.stringify({ metrics: [rule("host.*")] }))).toEqual({ ...DEFAULT_RETENTION, metrics: [rule("host.*")] });
    expect(() => retentionOf('{"metrics":{}}')).toThrow(RangeError);
  });
});

describe("the points of a metric rule", () => {
  it("stay past the age of the other points, and go at the age of their rule", () => {
    const store = openStore(":memory:", { rules: withMetrics(rule("host.memory.*")) });
    try {
      insert(store, point(T0 - 10 * DAY, MEMORY), point(T0 - 10 * DAY, "requests"), point(T0, "requests"));
      const first = store.prune(T0);
      expect([first.points, first.metrics["host.memory.*"]]).toEqual([{ aged: 1, capped: 0 }, { aged: 0, capped: 0 }]);
      expect(rulesOf(store)).toEqual([[MEMORY, "host.memory.*"], ["requests", null]]);
      expect(store.prune(T0 + 21 * DAY).metrics["host.memory.*"]).toEqual({ aged: 1, capped: 0 });
      expect(store.deleted().metrics["host.memory.*"]).toEqual({ aged: 1, capped: 0 });
    } finally {
      store.close();
    }
  });

  it("have their own size: a full rule deletes only its oldest points, and full points delete no point of a rule", () => {
    const rules: RetentionRules = { ...withMetrics(rule("host.*", 30 * DAY, 1000)), points: { maxAgeMs: 7 * DAY, maxBytes: 1000 } };
    const store = openStore(":memory:", { rules, batch: 3 });
    try {
      // The points of the rule are the oldest rows of the table.
      for (let i = 0; i < 40; i++) insert(store, point(T0 + i * MINUTE, MEMORY, i));
      const kept = count(store, "rule IS NOT NULL");
      expect(kept).toBeGreaterThan(0);
      expect(store.sizes().metrics["host.*"]?.bytes).toBeLessThanOrEqual(1000);
      expect(Number(store.db.prepare("SELECT MIN(value) AS v FROM points").get()?.["v"])).toBe(40 - kept);
      for (let i = 0; i < 40; i++) insert(store, point(T0 + DAY + i * MINUTE, "requests"));
      expect(store.sizes().points.bytes).toBeLessThanOrEqual(1000);
      expect(count(store, "rule IS NOT NULL")).toBe(kept);
      expect(sizeRows(store)).toEqual(tableRows(store));
    } finally {
      store.close();
    }
  });

  it("are in the answers of the queries as each other point", () => {
    const store = openStore(":memory:", { rules: withMetrics(rule("host.*")) });
    try {
      insert(store, point(T0 - 10 * DAY, MEMORY, 7), point(T0, MEMORY, 9), point(T0, "requests", 3));
      const window = { sinceMs: T0 - 20 * DAY, limit: 10 };
      expect(points(store.db, { ...window, name: MEMORY }).map((each) => each.value)).toEqual([9, 7]);
      expect(points(store.db, { ...window, name: "*" })).toHaveLength(3);
      expect(promql(store.db, { ...window, timeMs: T0 - 10 * DAY, query: "host_memory_used" }, T0)).toMatchObject({ series: [{ labels: { __name__: MEMORY }, points: [{ timeMs: T0 - 10 * DAY, value: 7 }] }] });
    } finally {
      store.close();
    }
  });

  it("are two parts of the metrics of the sink: the points with no rule, and the metrics of each rule", async () => {
    const store = openStore(":memory:", { rules: withMetrics(rule("host.*")) });
    try {
      insert(store, point(T0, MEMORY), point(T0, "requests"), point(T0, "requests"));
      const values = new Map((await sinkMetrics(() => store).readings(T0)).readings.map((reading) => [reading.series, reading.value]));
      expect(values.get(`${SINK_METRICS.rows}{otel_sink.signal="points"}`)).toBe(2);
      expect(values.get(`${SINK_METRICS.rows}{otel_sink.retention.rule="host.*",otel_sink.signal="metrics"}`)).toBe(1);
    } finally {
      store.close();
    }
  });
});

describe("a change of the metric rules", () => {
  it("moves the points of each metric to its new rule at the next open, and loses no point", () => {
    const path = join(folder, "reassign.db");
    const first = openStore(path);
    expect(hasIndex(first)).toBe(false);
    insert(first, point(T0, MEMORY), point(T0 + 1, "host.cpu"), point(T0 + 2, "requests"), point(T0 + 3, MEMORY));
    first.close();

    const second = openStore(path, { rules: withMetrics(rule(MEMORY), rule("host.*")) });
    expect(rulesOf(second)).toEqual([[MEMORY, MEMORY], ["host.cpu", "host.*"], ["requests", null], [MEMORY, MEMORY]]);
    expect(sizeRows(second)).toEqual(tableRows(second));
    second.close();

    const third = openStore(path, { rules: withMetrics(rule("host.*")) });
    expect(rulesOf(third)).toEqual([[MEMORY, "host.*"], ["host.cpu", "host.*"], ["requests", null], [MEMORY, "host.*"]]);
    expect(sizeRows(third)).toEqual(tableRows(third));
    expect(third.db.prepare("SELECT 1 FROM sizes WHERE signal = ?").get(metricSizeKey(MEMORY))).toBeUndefined();
    third.close();

    // With no metric rule, each point is a plain point again, and the inserts pay for no index.
    const fourth = openStore(path);
    expect(rulesOf(fourth).map((row) => (row as unknown[])[1])).toEqual([null, null, null, null]);
    expect([hasIndex(fourth), sizeRows(fourth)]).toEqual([false, tableRows(fourth)]);
    fourth.close();
  });

  it("opens a file from before the metric rules, with its points and their size", () => {
    const path = join(folder, "old.db");
    const old = new DatabaseSync(path);
    const step = MIGRATIONS.findIndex((sql) => typeof sql === "string" && sql.includes("ALTER TABLE points ADD COLUMN rule"));
    expect(step).toBe(MIGRATIONS.length - 1);
    migrate(old, MIGRATIONS.slice(0, step), { name: "otel-sink" });
    old.prepare("INSERT INTO points (time_ns, service, metric, attributes, value, bytes) VALUES (?, 'api', ?, '{}', 1, 70)").run(BigInt(T0) * 1_000_000n, MEMORY);
    old.close();
    const store = openStore(path, { rules: withMetrics(rule("host.*")) });
    try {
      expect(sizeRows(store)).toEqual({ [metricSizeKey("host.*")]: [1, 70] });
      insert(store, point(T0 + 1, "requests"));
      store.prune(T0 + 60 * DAY);
      expect([count(store), sizeRows(store)]).toEqual([0, {}]);
    } finally {
      store.close();
    }
  });
});

describe("the deletes of the points with metric rules", () => {
  it("search the index of the rules, so they do not walk the old points of a rule", () => {
    const store = openStore(":memory:", { rules: withMetrics(rule("host.*")) });
    try {
      const plan = (sql: string): string => store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((row) => String(row["detail"])).join("\n");
      for (const each of ["rule IS NULL AND time_ns < 5", "rule IS NULL", "rule = 'host.*' AND time_ns < 5", "rule = 'host.*'"]) {
        const steps = plan(`SELECT rowid FROM points WHERE ${each} ORDER BY time_ns LIMIT 5`);
        expect(steps, each).toMatch(/SEARCH points USING COVERING INDEX points_rule_time \(rule=\?/);
        expect(steps, each).not.toContain("TEMP B-TREE");
      }
    } finally {
      store.close();
    }
  });
});

describe("the size accounting of the points under random inserts, prunes and rule changes", () => {
  const NAMES = ["a.x", "a.y", "b.z", "c", "d"] as const;
  const PATTERNS = ["a.*", "a.x", "b.*", "c"];
  const randomRules = (r: Random): RetentionRules => ({
    ...withMetrics(...PATTERNS.filter(() => r.next() < 0.5).map((pattern) => rule(pattern, r.int(1, 30) * DAY, r.int(200, 2000)))),
    points: { maxAgeMs: 7 * DAY, maxBytes: r.int(200, 2000) },
  });
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`holds the table sizes equal to the rows, and each point at the rule of its metric (seed ${seed})`, () => {
      const r = random(seed);
      const path = join(folder, `property-${seed}.db`);
      let rules = randomRules(r);
      let store = openStore(path, { rules, batch: r.int(1, 5) });
      try {
        for (let step = 0; step < 25; step++) {
          const at = `seed ${seed} step ${step}`;
          const action = r.below(10);
          if (action < 6) {
            const rows = Array.from({ length: r.int(1, 6) }, () => point(T0 - r.int(0, 40) * DAY + r.int(0, 1000), r.pick(NAMES)));
            insert(store, ...rows);
            // The insert holds each rule that it touched at its size.
            for (const row of rows) {
              const touched = metricRuleOf(rules.metrics ?? [], row.metric);
              if (touched !== undefined) expect(store.sizes().metrics[touched.pattern]?.bytes, at).toBeLessThanOrEqual(touched.maxBytes);
            }
          } else if (action < 9) {
            const nowMs = T0 + r.int(0, 40) * DAY;
            if (store.prune(nowMs, r.int(1, 12)).done)
              for (const each of rules.metrics ?? []) {
                const old = store.db.prepare("SELECT COUNT(*) AS n FROM points WHERE rule = ? AND time_ns < ?").get(each.pattern, BigInt(nowMs - each.maxAgeMs) * 1_000_000n);
                expect(Number(old?.["n"]), `${at}: aged points of ${each.pattern}`).toBe(0);
              }
          } else {
            store.close();
            rules = randomRules(r);
            store = openStore(path, { rules, batch: r.int(1, 5) });
          }
          expect(sizeRows(store), at).toEqual(tableRows(store));
          for (const [metric, own] of rulesOf(store) as [string, string | null][]) expect(own, `${at}: rule of ${metric}`).toBe(metricRuleOf(rules.metrics ?? [], metric)?.pattern ?? null);
        }
      } finally {
        store.close();
      }
    });
  }
});
