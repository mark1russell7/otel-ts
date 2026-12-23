import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { random, seedOf, type Random } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { logs, traceId, type LogSpec } from "./fixtures.test-util.ts";
import { logRows, OtlpShapeError } from "./otlp.ts";
import { eventWindowOf } from "./api.ts";
import { errors, eventWindowProblems, events, trace, type EventWindow } from "./query.ts";
import { DEFAULT_RETENTION, eventRuleOf, retentionOf, retentionProblems, type EventRule, type RetentionRules } from "./retention.ts";
import { eventSizeKey, openStore, type Store } from "./store.ts";

const T0 = Date.UTC(2026, 11, 1, 12);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FLIP = "alerts.uptime.flip";

const rule = (pattern: string, maxAgeMs = 30 * DAY, maxBytes = 1024 * 1024): EventRule => ({ pattern, maxAgeMs, maxBytes });
const withEvents = (...rules: EventRule[]): RetentionRules => ({ ...DEFAULT_RETENTION, events: rules });
const flip = (timeMs: number, check: string, state: string, more: Partial<LogSpec> = {}): LogSpec => ({
  timeMs,
  severity: 9,
  body: `${check} is ${state}`,
  eventName: FLIP,
  attributes: { "alerts.check": check, "alerts.uptime.state": state },
  ...more,
});
const insertLogs = (store: Store, specs: readonly LogSpec[]): void => store.insert({ logs: logRows(logs(specs)) });
const count = (store: Store, table: string): number => Number(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.["n"]);

/** The rows of the table `sizes` with rows, as [rows, bytes] by key */
const sizeRows = (store: Store): Record<string, [number, number]> =>
  Object.fromEntries(store.db.prepare("SELECT signal, rows, bytes FROM sizes WHERE rows <> 0 ORDER BY signal").all().map((row) => [String(row["signal"]), [Number(row["rows"]), Number(row["bytes"])]]));
/** The same counts from the rows of the tables themselves */
const tableRows = (store: Store): Record<string, [number, number]> => {
  const found: Record<string, [number, number]> = {};
  for (const table of ["logs", "points", "spans"]) {
    const row = store.db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM ${table}`).get();
    if (Number(row?.["n"]) > 0) found[table] = [Number(row?.["n"]), Number(row?.["b"])];
  }
  for (const row of store.db.prepare("SELECT rule, COUNT(*) AS n, SUM(bytes) AS b FROM events GROUP BY rule").all()) found[eventSizeKey(String(row["rule"]))] = [Number(row["n"]), Number(row["b"])];
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)));
};

const folder = mkdtempSync(join(tmpdir(), "otel-sink-events-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("the event name of a log record", () => {
  it("is the eventName of OTLP JSON, or null when it is absent or empty", () => {
    const rows = logRows(logs([flip(T0, "a", "up"), { timeMs: T0, severity: 9, body: "plain" }, { timeMs: T0, severity: 9, body: "empty", eventName: "" }]));
    expect(rows.map((row) => row.eventName)).toEqual([FLIP, null, null]);
  });

  it("refuses an event name that is not a string", () => {
    const body = { resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: "1", eventName: 7 as unknown as string }] }] }] };
    expect(() => logRows(body)).toThrow(OtlpShapeError);
  });
});

describe("the event rules", () => {
  it("give an exact name before a prefix, and the longest prefix, in each order of the rules", () => {
    const rules = [rule("alerts.*"), rule("alerts.uptime.*"), rule(FLIP)];
    for (const order of [rules, [...rules].reverse()]) {
      expect(eventRuleOf(order, FLIP)?.pattern).toBe(FLIP);
      expect(eventRuleOf(order, "alerts.uptime.window")?.pattern).toBe("alerts.uptime.*");
      expect(eventRuleOf(order, "alerts.source")?.pattern).toBe("alerts.*");
      expect(eventRuleOf(order, "deploy.done")).toBeUndefined();
      // a pattern without a last * is one name, not a prefix
      expect(eventRuleOf(order, `${FLIP}.more`)?.pattern).toBe("alerts.uptime.*");
    }
  });

  it("refuse an empty pattern, a * that is not last, a pattern in two rules, a bad age and a sum past the hard limit", () => {
    expect(retentionProblems(withEvents(rule("a.*"), rule("b")))).toEqual([]);
    const bad = withEvents(rule(""), rule("a*b"), rule("c"), rule("c"), rule("d", 0));
    expect(retentionProblems(bad)).toEqual([
      "events[0]: pattern must be a name or a prefix with a last *",
      'events[1]: pattern "a*b" has a * that is not last',
      'events[3]: pattern "c" is in two rules',
      "events[4]: maxAgeMs must be a positive finite number",
    ]);
    expect(retentionProblems(withEvents(rule("big", DAY, 1024 * 1024 * 1024)))).toEqual([expect.stringMatching(/more than the hard limit/)]);
    expect(() => openStore(":memory:", { rules: bad })).toThrow(/retention rules have problems/);
  });

  it("come from a JSON text, with the default rule of each signal that the text does not give", () => {
    const rules = retentionOf(JSON.stringify({ logs: { maxAgeMs: DAY, maxBytes: 1000 }, events: [rule("alerts.*")] }));
    expect(rules).toEqual({ spans: DEFAULT_RETENTION.spans, logs: { maxAgeMs: DAY, maxBytes: 1000 }, points: DEFAULT_RETENTION.points, events: [rule("alerts.*")] });
    expect(retentionOf("{}")).toEqual(DEFAULT_RETENTION);
    expect(() => retentionOf("[]")).toThrow(RangeError);
    expect(() => retentionOf('{"events":7}')).toThrow(RangeError);
    expect(() => retentionOf("{")).toThrow(SyntaxError);
  });
});

describe("the events in the store", () => {
  it("keeps each event of a rule in the events of that rule, and counts them in the table sizes", () => {
    const store = openStore(":memory:", { rules: withEvents(rule("alerts.uptime.*")) });
    try {
      insertLogs(store, [flip(T0, "a", "down"), flip(T0 + 1, "a", "up"), { timeMs: T0, severity: 9, body: "plain" }, { timeMs: T0, severity: 9, body: "x", eventName: "deploy.done" }]);
      expect([count(store, "events"), count(store, "logs")]).toEqual([2, 2]);
      const sizes = store.sizes();
      expect(sizes.logs.rows).toBe(2);
      expect(sizes.events["alerts.uptime.*"]?.rows).toBe(2);
      expect(sizeRows(store)).toEqual(tableRows(store));
    } finally {
      store.close();
    }
  });

  it("deletes the events past the age of their rule, not the age of the logs", () => {
    const store = openStore(":memory:", { rules: withEvents(rule("alerts.uptime.*", 30 * DAY)) });
    try {
      insertLogs(store, [flip(T0 - 10 * DAY, "a", "down"), { timeMs: T0 - 10 * DAY, severity: 9, body: "old" }]);
      const first = store.prune(T0);
      expect([first.logs.aged, first.events["alerts.uptime.*"]?.aged]).toEqual([1, 0]);
      expect(store.prune(T0 + 21 * DAY).events["alerts.uptime.*"]).toEqual({ aged: 1, capped: 0 });
      expect(count(store, "events")).toBe(0);
    } finally {
      store.close();
    }
  });

  it("holds the events of each rule at its size at each insert, and deletes the oldest first", () => {
    const store = openStore(":memory:", { rules: withEvents(rule("alerts.uptime.*", 30 * DAY, 2000)), batch: 3 });
    try {
      insertLogs(store, [{ timeMs: T0, severity: 9, body: "plain" }]);
      for (let i = 0; i < 40; i++) {
        insertLogs(store, [flip(T0 + i * MINUTE, `check-${i}`, "up")]);
        expect(store.sizes().events["alerts.uptime.*"]?.bytes).toBeLessThanOrEqual(2000);
      }
      const kept = count(store, "events");
      const oldest = Number(store.db.prepare("SELECT MIN(time_ns) / 1000000 AS t FROM events").get()?.["t"]);
      expect(kept).toBeGreaterThan(0);
      expect(oldest).toBe(T0 + (40 - kept) * MINUTE);
      expect(count(store, "logs")).toBe(1);
    } finally {
      store.close();
    }
  });

  it("gives each rule its turn when one prune budget does not reach all the rules", () => {
    // Each part takes one delete for its age. With 3 signals, the profiles and 5 rules, a budget of 2 reaches 2 parts at most.
    const patterns = ["e0", "e1", "e2", "e3", "e4"];
    const store = openStore(":memory:", { rules: withEvents(...patterns.map((pattern) => rule(pattern, DAY))) });
    try {
      insertLogs(store, patterns.map((pattern) => ({ timeMs: T0 - 2 * DAY, severity: 9, body: pattern, eventName: pattern })));
      let prunes = 0;
      while (count(store, "events") > 0 && prunes < 10) {
        store.prune(T0, 2);
        prunes++;
      }
      // 9 parts at 2 deletes each: 5 prunes, and the last ends with all the rules pruned
      expect([count(store, "events"), prunes]).toEqual([0, 5]);
      expect(store.prune(T0, 9).done).toBe(true);
    } finally {
      store.close();
    }
  });

  it("moves the log records to the table of their rule when the rules change between two opens", () => {
    const path = join(folder, "reassign.db");
    const first = openStore(path, { rules: withEvents(rule("alerts.uptime.*")) });
    insertLogs(first, [flip(T0, "a", "down"), flip(T0 + 1, "a", "up"), flip(T0 + 2, "b", "down", { eventName: "alerts.uptime.window" }), { timeMs: T0, severity: 9, body: "x", eventName: "deploy.done" }]);
    first.close();

    // The flips go to their new rule, the window event goes to the logs, and deploy.done comes from the logs
    const second = openStore(path, { rules: withEvents(rule(FLIP), rule("deploy.*")) });
    const rulesOf = (store: Store) => store.db.prepare("SELECT event_name AS name, rule FROM events ORDER BY time_ns, event_name").all().map((row) => [row["name"], row["rule"]]);
    expect(rulesOf(second)).toEqual([
      [FLIP, FLIP],
      ["deploy.done", "deploy.*"],
      [FLIP, FLIP],
    ]);
    expect(count(second, "logs")).toBe(1);
    expect(sizeRows(second)).toEqual(tableRows(second));
    expect(Object.keys(sizeRows(second))).not.toContain(eventSizeKey("alerts.uptime.*"));
    second.close();

    // Without event rules, each record is a log again, and no record is lost
    const third = openStore(path);
    expect([count(third, "events"), count(third, "logs")]).toEqual([0, 4]);
    expect(sizeRows(third)).toEqual(tableRows(third));
    third.close();
  });
});

describe("the query of events", () => {
  const filled = () => {
    const store = openStore(":memory:", { rules: withEvents(rule("alerts.uptime.*")) });
    insertLogs(store, [
      flip(T0, "a", "down"),
      flip(T0 + 10, "b", "down", { severity: 17, trace: 7 }),
      flip(T0 + 20, "a", "up"),
      flip(T0 + 30, "a", "down", { eventName: "alerts.uptime.window" }),
      { timeMs: T0 + 40, severity: 9, body: "deployed", eventName: "deploy.done" },
      { timeMs: T0 + 50, severity: 9, body: "odd", eventName: "odd[1]?" },
      { timeMs: T0 + 60, severity: 9, body: "plain" },
    ]);
    return store;
  };
  const window = { sinceMs: T0 - MINUTE, limit: 10 };
  const bodies = (found: readonly { body: string | null }[]) => found.map((log) => log.body);

  it("give the events of one name or of a prefix, the newest first, from the two tables", () => {
    const store = filled();
    try {
      expect(bodies(events(store.db, { ...window, name: FLIP }))).toEqual(["a is up", "b is down", "a is down"]);
      expect(bodies(events(store.db, { ...window, name: "alerts.*" }))).toEqual(["a is down", "a is up", "b is down", "a is down"]);
      expect(events(store.db, { ...window, name: "deploy.done" }).map((log) => [log.body, log.eventName])).toEqual([["deployed", "deploy.done"]]);
      expect(bodies(events(store.db, { ...window, name: FLIP, limit: 1 }))).toEqual(["a is up"]);
      expect(events(store.db, { ...window, name: FLIP, sinceMs: T0 + 15 })).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("read the characters of GLOB in a name as the characters themselves", () => {
    const store = filled();
    try {
      expect(bodies(events(store.db, { ...window, name: "odd[1]?" }))).toEqual(["odd"]);
      expect(bodies(events(store.db, { ...window, name: "odd[*" }))).toEqual(["odd"]);
      expect(events(store.db, { ...window, name: "odd?1]?" })).toEqual([]);
      expect(events(store.db, { ...window, name: "alerts" })).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("give the newest event of each name and each value of the distinct attribute", () => {
    const store = filled();
    try {
      const last = events(store.db, { ...window, name: FLIP, distinct: "alerts.check" });
      expect(last.map((log) => [log.attributes["alerts.check"], log.attributes["alerts.uptime.state"]])).toEqual([
        ["a", "up"],
        ["b", "down"],
      ]);
      expect(events(store.db, { ...window, name: "alerts.*", distinct: "alerts.check" })).toHaveLength(3);
    } finally {
      store.close();
    }
  });

  it("give the largest numbers of an attribute first, each with its number", () => {
    const store = openStore(":memory:", { rules: withEvents(rule("lag.long*")) });
    const task = (index: number, name: string, attributes: NonNullable<LogSpec["attributes"]>) => ({ timeMs: T0 + index, severity: 9, body: `task ${index}`, eventName: name, attributes });
    try {
      insertLogs(store, [
        task(0, "lag.task", { duration_ms: 90.5, page: "a" }),
        task(1, "lag.longtask", { duration_ms: 400, page: "a" }),
        task(2, "lag.task", { duration_ms: 90.5, page: "b" }),
        task(3, "lag.task", { duration_ms: 7, page: "a" }),
        // A text, a null and an absent key are no number.
        task(4, "lag.task", { duration_ms: "900", page: "b" }),
        task(5, "lag.task", { page: "c" }),
      ]);
      const of = (more: Partial<EventWindow>) => events(store.db, { ...window, name: "lag.*", order: "duration_ms", ...more }).map((event) => [event.body, event.rank]);
      expect(of({})).toEqual([["task 1", 400], ["task 2", 90.5], ["task 0", 90.5], ["task 3", 7]]);
      expect(of({ limit: 1 })).toEqual([["task 1", 400]]);
      expect(of({ sinceMs: T0 + 2 })).toEqual([["task 2", 90.5], ["task 3", 7]]);
      expect(of({ order: "page" })).toEqual([]);
      // The newest event with a number of each name and each page
      expect(of({ distinct: "page" })).toEqual([["task 1", 400], ["task 2", 90.5], ["task 3", 7]]);
      // With no order, no event has the field: a caller can see an older sink.
      expect(events(store.db, { ...window, name: "lag.*" }).some((event) => "rank" in event)).toBe(false);
    } finally {
      store.close();
    }
  });

  it("give the same top as a sort of all the events, for each input", () => {
    fc.assert(
      fc.property(fc.array(fc.option(fc.double({ noNaN: true, noDefaultInfinity: true }), { nil: undefined }), { maxLength: 30 }), fc.integer({ min: 1, max: 12 }), (values, limit) => {
        const store = openStore(":memory:");
        try {
          insertLogs(store, values.map((value, index) => ({ timeMs: T0 + index, severity: 9, body: String(index), eventName: FLIP, ...(value === undefined ? {} : { attributes: { value } }) })));
          const top = events(store.db, { ...window, name: FLIP, order: "value", limit });
          const all = values.flatMap((value, index) => (value === undefined ? [] : [{ value, index }]));
          expect(top.map((event) => event.body)).toEqual(all.sort((a, b) => b.value - a.value || b.index - a.index).slice(0, limit).map((one) => String(one.index)));
        } finally {
          store.close();
        }
      }),
      { seed: seedOf("otel-sink/events-order"), numRuns: 60 },
    );
  });

  it("refuse an order that is not an attribute key, and read it from the query string", () => {
    expect(eventWindowProblems({ ...window, name: FLIP, order: "" })).toEqual(["order must be an attribute key with no double quote"]);
    expect(eventWindowProblems({ ...window, name: FLIP, order: 'a"b' })).toHaveLength(1);
    expect(eventWindowProblems(eventWindowOf(`/api/events?name=${FLIP}&order=duration_ms`, T0))).toEqual([]);
    expect(eventWindowOf(`/api/events?name=${FLIP}&order=duration_ms`, T0)).toMatchObject({ name: FLIP, order: "duration_ms" });
  });

  it("read a distinct attribute key with a backslash", () => {
    const store = openStore(":memory:");
    try {
      const key = "check\\id";
      insertLogs(store, ["a", "b", "a"].map((check, index) => ({ timeMs: T0 + index, severity: 9, body: check, eventName: FLIP, attributes: { [key]: check } })));
      expect(events(store.db, { ...window, name: FLIP, distinct: key }).map((log) => log.attributes[key])).toEqual(["a", "b"]);
    } finally {
      store.close();
    }
  });

  it("put the events in the errors and in their trace", () => {
    const store = filled();
    try {
      expect(errors(store.db, window).logs.map((log) => [log.body, log.eventName])).toEqual([["b is down", FLIP]]);
      expect(bodies(trace(store.db, traceId(7)).logs)).toEqual(["b is down"]);
    } finally {
      store.close();
    }
  });

  it("refuse an empty name, a * that is not last and a distinct key with a double quote", () => {
    expect(eventWindowProblems({ ...window, name: "a.*", distinct: "alerts.check" })).toEqual([]);
    expect(eventWindowProblems({ ...window, name: "" })).toHaveLength(1);
    expect(eventWindowProblems({ ...window, name: "a*b" })).toHaveLength(1);
    expect(eventWindowProblems({ ...window, name: "a", distinct: 'x"y' })).toHaveLength(1);
    expect(eventWindowProblems({ ...window, name: "a", distinct: "" })).toHaveLength(1);
  });
});

describe("the size accounting under random inserts, prunes and rule changes", () => {
  const NAMES = ["a.x", "a.y", "b.z", "c", undefined] as const;
  const PATTERNS = ["a.*", "a.x", "b.*", "c"];
  const randomRules = (r: Random): RetentionRules =>
    withEvents(...PATTERNS.filter(() => r.next() < 0.5).map((pattern) => rule(pattern, r.int(1, 30) * DAY, r.int(400, 4000))));
  const check = (store: Store, rules: RetentionRules, at: string): void => {
    expect(sizeRows(store), at).toEqual(tableRows(store));
    for (const row of store.db.prepare("SELECT DISTINCT event_name AS name, rule FROM events").all())
      expect(eventRuleOf(rules.events ?? [], String(row["name"]))?.pattern, `${at}: rule of ${String(row["name"])}`).toBe(row["rule"]);
    for (const row of store.db.prepare("SELECT DISTINCT event_name AS name FROM logs WHERE event_name IS NOT NULL").all())
      expect(eventRuleOf(rules.events ?? [], String(row["name"])), `${at}: ${String(row["name"])} stays in the logs`).toBeUndefined();
  };

  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
    it(`holds the table sizes equal to the rows, and each record in the table of its rule (seed ${seed})`, () => {
      const r = random(seed);
      const path = join(folder, `property-${seed}.db`);
      let rules = randomRules(r);
      let store = openStore(path, { rules, batch: r.int(1, 5) });
      try {
        for (let step = 0; step < 25; step++) {
          const at = `seed ${seed} step ${step}`;
          const action = r.below(10);
          if (action < 6) {
            const specs = Array.from({ length: r.int(1, 6) }, (): LogSpec => {
              const name = r.pick(NAMES);
              return { timeMs: T0 - r.int(0, 40) * DAY + r.int(0, 1000), severity: r.pick([9, 17]), body: "x".repeat(r.int(0, 300)), ...(name === undefined ? {} : { eventName: name }) };
            });
            insertLogs(store, specs);
            // the insert holds each rule that it touched at its size
            for (const spec of specs) {
              const touched = spec.eventName === undefined ? undefined : eventRuleOf(rules.events ?? [], spec.eventName);
              if (touched !== undefined) expect(store.sizes().events[touched.pattern]?.bytes ?? 0, at).toBeLessThanOrEqual(touched.maxBytes);
            }
          } else if (action < 9) {
            const nowMs = T0 + r.int(0, 40) * DAY;
            const pruned = store.prune(nowMs, r.int(1, 12));
            if (pruned.done)
              for (const eventRule of rules.events ?? []) {
                const cutoffNs = BigInt(Math.floor(nowMs - eventRule.maxAgeMs)) * 1_000_000n;
                const old = store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE rule = ? AND time_ns < ?").get(eventRule.pattern, cutoffNs);
                expect(Number(old?.["n"]), `${at}: aged events of ${eventRule.pattern}`).toBe(0);
                expect(store.sizes().events[eventRule.pattern]?.bytes ?? 0, `${at}: size of ${eventRule.pattern}`).toBeLessThanOrEqual(eventRule.maxBytes);
              }
          } else {
            store.close();
            rules = randomRules(r);
            store = openStore(path, { rules, batch: r.int(1, 5) });
          }
          check(store, rules, at);
        }
      } finally {
        store.close();
      }
    });
  }
});
