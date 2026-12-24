import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanStatusCode } from "@opentelemetry/api";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ALERT_NOTIFICATION_EVENT,
  ALERT_STATE_EVENT,
  alertEngine,
  alertingOf,
  alertingProblems,
  ALERT_ATTRIBUTES,
  instanceIdOf,
  MAX_ALERT_RANGE_MS,
  RESTORE_PAGE,
  nextState,
  reduce,
  routesOf,
  type AlertingConfig,
  type AlertNotification,
  type AlertRule,
  type InstanceState,
  type NotificationPolicy,
} from "./alerting.ts";
import { logRows, type LogRow, type PointRow } from "./otlp.ts";
import { logs } from "./fixtures.test-util.ts";
import { events } from "./query.ts";
import { silencesOf } from "./silences.ts";
import { openStore, type Store } from "./store.ts";
import { sinkMetrics, SINK_METRICS } from "./metrics.ts";

const T0 = 1_700_000_000_000;
const MIN = 60_000;

const RULE: AlertRule = {
  id: "queue-deep",
  title: "The queue is deep",
  query: { language: "promql", text: 'queue_depth{service="api"}', rangeMs: MIN, stepMs: MIN },
  condition: { op: ">", threshold: 5 },
  pendingMs: 2 * MIN,
  labels: { team: "core" },
  severity: "severe",
};

const point = (atMs: number, value: number, service = "api"): PointRow => ({
  timeNs: BigInt(atMs) * 1_000_000n,
  service,
  metric: "queue_depth",
  attributes: "{}",
  value,
  histogram: null,
});

const value = (v: number) => ({ kind: "value", value: v }) as const;

describe("the state of an instance", () => {
  it("goes from normal to pending, then to alerting after the pending time, and back to normal", () => {
    let s: InstanceState | undefined;
    s = nextState(RULE, s, value(10), T0);
    expect([s.state, s.activeMs]).toEqual(["pending", T0]);
    s = nextState(RULE, s, value(10), T0 + MIN);
    expect([s.state, s.sinceMs]).toEqual(["pending", T0]);
    s = nextState(RULE, s, value(10), T0 + 2 * MIN);
    expect([s.state, s.sinceMs, s.activeMs]).toEqual(["alerting", T0 + 2 * MIN, T0]);
    s = nextState(RULE, s, value(1), T0 + 3 * MIN);
    expect([s.state, s.activeMs, s.value]).toEqual(["normal", null, 1]);
  });

  it("drops a pending instance at the first value under the threshold", () => {
    const pending = nextState(RULE, undefined, value(10), T0);
    expect(nextState(RULE, pending, value(1), T0 + MIN).state).toBe("normal");
    expect(nextState(RULE, pending, { kind: "absent" }, T0 + MIN).state).toBe("normal");
  });

  it("fires at once with no pending time, and keeps firing for keepFiringMs", () => {
    const rule = { ...RULE, pendingMs: 0, keepFiringMs: 2 * MIN };
    const firing = nextState(rule, undefined, value(10), T0);
    expect(firing.state).toBe("alerting");
    const recovering = nextState(rule, firing, value(1), T0 + MIN);
    expect(recovering.state).toBe("recovering");
    expect(nextState(rule, recovering, value(1), T0 + 2 * MIN).state).toBe("recovering");
    expect(nextState(rule, recovering, value(1), T0 + 3 * MIN).state).toBe("normal");
    expect(nextState(rule, recovering, value(10), T0 + 2 * MIN)).toMatchObject({ state: "alerting", activeMs: T0 });
  });

  it("follows the noData and onError options", () => {
    const firing = nextState({ ...RULE, pendingMs: 0 }, undefined, value(10), T0);
    expect(nextState(RULE, firing, { kind: "nodata" }, T0 + MIN).state).toBe("nodata");
    expect(nextState({ ...RULE, noData: "keep" }, firing, { kind: "nodata" }, T0 + MIN)).toBe(firing);
    expect(nextState({ ...RULE, noData: "normal" }, firing, { kind: "nodata" }, T0 + MIN).state).toBe("normal");
    expect(nextState({ ...RULE, noData: "alerting", pendingMs: 0 }, undefined, { kind: "nodata" }, T0).state).toBe("alerting");
    expect(nextState(RULE, undefined, { kind: "error", message: "bad" }, T0)).toMatchObject({ state: "error", error: "bad" });
    expect(nextState({ ...RULE, onError: "keep" }, firing, { kind: "error", message: "bad" }, T0 + MIN)).toBe(firing);
  });

  // The model: with no keepFiringMs, an instance is alerting exactly when each value from a time at least pendingMs
  // before now passed the threshold, with no break. It is pending when the run of such values is shorter.
  const SEEDS = seedsFrom(process.env["SEED"], [seedOf("alert-state-model"), seedOf("alert-state-model-2")]);
  it("matches the model of a run of values over the threshold, for any sequence of values and times", () => {
    for (const seed of SEEDS)
      fc.assert(
        fc.property(
          fc.array(fc.tuple(fc.integer({ min: 1, max: 5 * MIN }), fc.integer({ min: 0, max: 10 })), { minLength: 1, maxLength: 30 }),
          fc.integer({ min: 0, max: 6 * MIN }),
          (steps, pendingMs) => {
            const rule = { ...RULE, pendingMs };
            let state: InstanceState | undefined;
            let now = T0;
            let runStart: number | null = null;
            for (const [gap, v] of steps) {
              now += gap;
              state = nextState(rule, state, value(v), now);
              runStart = v > 5 ? (runStart ?? now) : null;
              const want = runStart === null ? "normal" : now - runStart >= pendingMs ? "alerting" : "pending";
              if (state.state !== want) return false;
              if (runStart !== null && state.activeMs !== runStart) return false;
            }
            return true;
          },
        ),
        { seed, numRuns: 200 },
      );
  });
});

describe("the reducers, the silences and the policy tree", () => {
  it("reduce the points of a series to one value", () => {
    expect([reduce([1, 5, 3], "last"), reduce([1, 5, 3], "max"), reduce([1, 5, 3], "min"), reduce([1, 5, 3], "mean"), reduce([1, 5, 3], "sum")]).toEqual([3, 5, 1, 3, 9]);
    expect([reduce([], "last"), reduce([], "count"), reduce([Number.NaN, 2], "count")]).toEqual([null, 0, 1]);
  });

  it("select the active silences by their matchers and their time", () => {
    const silences = [
      { id: "night", matchers: [{ label: "team", op: "=" as const, value: "core" }], startsMs: T0, endsMs: T0 + MIN },
      { id: "queues", matchers: [{ label: "alertname", op: "=~" as const, value: "queue-.*" }], startsMs: T0, endsMs: T0 + 10 * MIN },
      { id: "other", matchers: [{ label: "team", op: "!=" as const, value: "core" }], startsMs: T0, endsMs: T0 + 10 * MIN },
    ];
    const labels = { alertname: "queue-deep", team: "core" };
    expect(silencesOf(labels, silences, T0)).toEqual(["night", "queues"]);
    expect(silencesOf(labels, silences, T0 + MIN)).toEqual(["queues"]);
    expect(silencesOf(labels, silences, T0 - 1)).toEqual([]);
  });

  it("route an instance to the first matching child, to the next children with continue, and else to the parent", () => {
    const policy: NotificationPolicy = {
      contactPoint: "phone",
      repeatIntervalMs: 60 * MIN,
      routes: [
        { matchers: [{ label: "team", op: "=", value: "core" }], contactPoint: "core-topic", continue: true },
        { matchers: [{ label: "alertname", op: "=~", value: "queue-.*" }], contactPoint: "queues", repeatIntervalMs: 5 * MIN },
        { matchers: [{ label: "team", op: "=", value: "core" }], contactPoint: "never" },
      ],
    };
    expect(routesOf({ alertname: "queue-deep", team: "core" }, policy)).toEqual([
      { contactPoint: "core-topic", repeatIntervalMs: 60 * MIN },
      { contactPoint: "queues", repeatIntervalMs: 5 * MIN },
    ]);
    expect(routesOf({ alertname: "disk", team: "web" }, policy)).toEqual([{ contactPoint: "phone", repeatIntervalMs: 60 * MIN }]);
    expect(routesOf({ alertname: "disk" }, undefined)).toEqual([]);
  });

  it("refuse a config with problems", () => {
    const bad: AlertingConfig = {
      rules: [RULE, { ...RULE, title: " ", pendingMs: -1, query: { ...RULE.query, text: "" } }],
      contactPoints: [{ name: "phone", kind: "ntfy" }],
      policy: { routes: [{ contactPoint: "nobody", matchers: [{ label: "a", op: "=~", value: "(" }] }] },
      silences: [{ id: "s", matchers: [], startsMs: T0, endsMs: T0 }],
    };
    expect(alertingProblems(bad)).toEqual([
      "rule queue-deep: the id is not unique",
      "rule queue-deep: the title is empty",
      "rule queue-deep: the query is empty",
      "rule queue-deep: pendingMs must be a finite number of at least 0",
      expect.stringContaining("policy.routes[0]: the regular expression is not valid"),
      "policy.routes[0]: no contact point nobody",
      "policy: the root needs a contact point",
      "silence s: a silence needs at least one matcher",
      "silence s: the end must be after the start",
    ]);
    expect(alertingProblems({ rules: [RULE] })).toEqual([]);
    // The window has a maximum, and the step must give at most 1000 points in it.
    const ranged = (rangeMs: number, stepMs?: number): AlertingConfig => ({ rules: [{ ...RULE, query: { language: "promql", text: "up", rangeMs, stepMs } }] });
    expect(alertingProblems(ranged(MAX_ALERT_RANGE_MS))).toEqual([]);
    expect(alertingProblems(ranged(MAX_ALERT_RANGE_MS + 1))).toEqual([`rule queue-deep: rangeMs must be at most ${MAX_ALERT_RANGE_MS} (12 hours)`]);
    expect(alertingProblems(ranged(60 * MIN, 1000))).toEqual(["rule queue-deep: stepMs must give at most 1000 points in rangeMs"]);
    expect(alertingOf(JSON.stringify(CONFIG))).toEqual(CONFIG);
    expect(() => alertingOf("[]")).toThrow(RangeError);
    expect(() => alertEngine(bad, () => openStore(":memory:"))).toThrow(RangeError);
  });
});

const CONFIG: AlertingConfig = {
  rules: [RULE],
  contactPoints: [{ name: "phone", kind: "ntfy", settings: { topic: "alerts" } }],
  policy: { contactPoint: "phone", repeatIntervalMs: 10 * MIN },
};

const stateEvents = (store: Store) =>
  events(store.db, { name: ALERT_STATE_EVENT, sinceMs: 0, limit: 100 })
    .reverse()
    .map((e) => [e.timeMs - T0, e.attributes["otel_sink.alert.previous"], e.attributes["otel_sink.alert.state"]]);

const noticeEvents = (store: Store) =>
  events(store.db, { name: ALERT_NOTIFICATION_EVENT, sinceMs: 0, limit: 100 })
    .reverse()
    .map((e) => [e.timeMs - T0, e.attributes["otel_sink.alert.operation"], e.attributes["otel_sink.alert.delivery"]]);

describe("the alert engine on a store", () => {
  it("writes each change of a state as an event, and sends CAP notices for the firing, a repeat and the end", async () => {
    const store = openStore(":memory:");
    const sent: AlertNotification[] = [];
    try {
      // A gauge holds for 5 minutes after its point, so the gauge has a point each minute.
      store.insert({ points: Array.from({ length: 13 }, (_, minute) => point(T0 + minute * MIN, 10)) });
      const engine = alertEngine(CONFIG, () => store, { onNotification: (n) => void sent.push(n) });
      for (const at of [0.5, 1.5, 2.5, 7.5, 12.5]) await engine.tick(T0 + at * MIN);
      store.insert({ points: [point(T0 + 13 * MIN, 1)] });
      await engine.tick(T0 + 13.5 * MIN);
      expect(stateEvents(store)).toEqual([
        [0.5 * MIN, "normal", "pending"],
        [2.5 * MIN, "pending", "alerting"],
        [13.5 * MIN, "alerting", "normal"],
      ]);
      expect(sent.map((n) => [n.atMs - T0, n.cap.msgType, n.contactPoint, n.cap.severity, n.cap.urgency])).toEqual([
        [2.5 * MIN, "alert", "phone", "severe", "immediate"],
        [12.5 * MIN, "update", "phone", "severe", "immediate"],
        [13.5 * MIN, "cancel", "phone", "severe", "past"],
      ]);
      expect(sent[0]).toMatchObject({
        rule: "queue-deep",
        labels: { __name__: "queue_depth", service: "api", team: "core", alertname: "queue-deep" },
        value: 10,
        cap: { status: "actual", category: "system", certainty: "observed", event: "The queue is deep", headline: "The queue is deep: firing (value 10)" },
      });
      expect(noticeEvents(store)).toEqual([
        [2.5 * MIN, "alert", "sent"],
        [12.5 * MIN, "update", "sent"],
        [13.5 * MIN, "cancel", "sent"],
      ]);
      const view = engine.view(T0 + 13.5 * MIN);
      expect(view.rules[0]?.instances.map((i) => [i.state, i.value, i.contactPoints])).toEqual([["normal", 1, ["phone"]]]);
      expect(engine.counts()).toMatchObject({ evaluations: { ok: 6, error: 0 }, notifications: { alert: 1, update: 1, cancel: 1 } });
    } finally {
      store.close();
    }
  });

  it("keeps the state history but sends no notice while a silence holds, and sends the alert after it ends", async () => {
    const store = openStore(":memory:");
    const sent: AlertNotification[] = [];
    try {
      store.insert({ points: [point(T0, 10)] });
      const silence = { id: "work", matchers: [{ label: "team", op: "=" as const, value: "core" }], startsMs: T0, endsMs: T0 + 4 * MIN };
      const engine = alertEngine({ ...CONFIG, rules: [{ ...RULE, pendingMs: 0 }], silences: [silence] }, () => store, { onNotification: (n) => void sent.push(n) });
      await engine.tick(T0 + MIN);
      expect(engine.view(T0 + MIN).rules[0]?.instances[0]).toMatchObject({ state: "alerting", silencedBy: ["work"], contactPoints: ["phone"] });
      await engine.tick(T0 + 2 * MIN);
      expect(sent).toEqual([]);
      expect(events(store.db, { name: ALERT_STATE_EVENT, sinceMs: 0, limit: 10 })[0]?.attributes["otel_sink.alert.silenced"]).toBe("work");
      await engine.tick(T0 + 4.5 * MIN);
      expect(sent.map((n) => [n.atMs - T0, n.cap.msgType])).toEqual([[4.5 * MIN, "alert"]]);
      expect(engine.counts().notifications.silenced).toBe(2);
    } finally {
      store.close();
    }
  });

  it("sends a notice for no data by default, as Grafana does, and its end when the data comes back", async () => {
    const store = openStore(":memory:");
    const sent: AlertNotification[] = [];
    try {
      const engine = alertEngine({ ...CONFIG, rules: [{ ...RULE, pendingMs: 0 }] }, () => store, { onNotification: (n) => void sent.push(n) });
      await engine.tick(T0 + MIN);
      store.insert({ points: [point(T0 + 2 * MIN, 1)] });
      await engine.tick(T0 + 2 * MIN);
      expect(sent.map((n) => [n.atMs - T0, n.cap.msgType, n.state, n.cap.headline])).toEqual([
        [MIN, "alert", "nodata", "The queue is deep: no data"],
        [2 * MIN, "cancel", "normal", "The queue is deep: resolved"],
      ]);
      // A rule with the option noData "normal" sends nothing.
      const quiet: AlertNotification[] = [];
      await alertEngine({ ...CONFIG, rules: [{ ...RULE, id: "quiet", noData: "normal" }] }, () => store, { onNotification: (n) => void quiet.push(n) }).tick(T0 + 20 * MIN);
      expect(quiet).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("restores each firing instance after a restart, also past one page of the read", async () => {
    const store = openStore(":memory:");
    try {
      const count = RESTORE_PAGE + 500;
      const row = (index: number, state: string, atMs: number): LogRow => {
        const labels = { alertname: RULE.id, shard: String(index) };
        return {
          timeNs: BigInt(atMs) * 1_000_000n,
          service: "otel-sink",
          severity: 13,
          body: "state",
          traceId: null,
          spanId: null,
          eventName: ALERT_STATE_EVENT,
          attributes: JSON.stringify({
            [ALERT_ATTRIBUTES.rule]: RULE.id,
            [ALERT_ATTRIBUTES.instance]: instanceIdOf(labels),
            [ALERT_ATTRIBUTES.labels]: JSON.stringify(labels),
            [ALERT_ATTRIBUTES.state]: state,
            [ALERT_ATTRIBUTES.previous]: "normal",
          }),
        };
      };
      // All the states of one tick have one time, so a read by time cannot page them.
      store.insert({ logs: Array.from({ length: count }, (_, index) => row(index, "alerting", T0)) });
      // Only the newest state of an instance counts: instance 0 ended later.
      store.insert({ logs: [row(0, "normal", T0 + MIN)] });
      const sent: AlertNotification[] = [];
      // No series and noData "keep": each restored instance keeps its state.
      const engine = alertEngine({ ...CONFIG, rules: [{ ...RULE, noData: "keep" }] }, () => store, { onNotification: (n) => void sent.push(n) });
      await engine.tick(T0 + 2 * MIN);
      expect(engine.counts().instances.alerting).toBe(count - 1);
      expect(sent).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("reads the newest states after a restart, and so sends no second alert", async () => {
    const store = openStore(":memory:");
    try {
      store.insert({ points: [point(T0, 10)] });
      const first: AlertNotification[] = [];
      const config = { ...CONFIG, rules: [{ ...RULE, pendingMs: 0 }] };
      await alertEngine(config, () => store, { onNotification: (n) => void first.push(n) }).tick(T0 + MIN);
      expect(first.map((n) => n.cap.msgType)).toEqual(["alert"]);
      const second: AlertNotification[] = [];
      const restarted = alertEngine(config, () => store, { onNotification: (n) => void second.push(n) });
      await restarted.tick(T0 + 2 * MIN);
      expect(second).toEqual([]);
      expect(restarted.view(T0 + 2 * MIN).rules[0]?.instances[0]).toMatchObject({ state: "alerting", sinceMs: T0 + MIN });
      expect(stateEvents(store)).toEqual([[MIN, "normal", "alerting"]]);
    } finally {
      store.close();
    }
  });
});

describe("a rule on the error budget of a workflow", () => {
  const HOUR = 60 * MIN;
  const LABELS = 'service="api", workflow_id="echo"';
  const total = (metric: string) => `sum(increase({"${metric}", ${LABELS}}[72h]))`;
  const BUDGET: AlertRule = {
    id: "budget-spent",
    title: "The error budget is spent",
    // The rest of the budget: 1 is a full budget, and 0 is a spent budget. The target is 95 % good runs in 3 days.
    query: { language: "promql", text: `1 - ${total("workflow.run.errors")} / (${total("workflow.runs")} * 0.05)` },
    condition: { op: "<=", threshold: 1e-9 },
    pendingMs: 0,
    noData: "normal",
  };
  const runs = (atMs: number, metric: string, count: number, workflow = "echo"): PointRow => ({
    timeNs: BigInt(atMs) * 1_000_000n,
    service: "api",
    metric,
    attributes: JSON.stringify({ "workflow.id": workflow }),
    value: count,
    histogram: null,
  });

  it("gives an event and a notice when the errors spend the budget, and none before", async () => {
    const store = openStore(":memory:");
    const sent: AlertNotification[] = [];
    try {
      const engine = alertEngine({ ...CONFIG, rules: [BUDGET] }, () => store, { onNotification: (n) => void sent.push(n) });
      // No run yet: a division of nothing is no data, thus the rule stays normal.
      await engine.tick(T0);
      expect(engine.view(T0).rules[0]?.instances.map((i) => i.state)).toEqual(["normal"]);
      // 100 runs with 2 errors spend 40 % of a budget of 5 errors. The errors of another workflow do not count.
      store.insert({ points: [0, 1, 2].flatMap((h) => [runs(T0 + h * HOUR, "workflow.runs", h * 50), runs(T0 + h * HOUR, "workflow.run.errors", h), runs(T0 + h * HOUR, "workflow.run.errors", h * 50, "other")]) });
      await engine.tick(T0 + 2 * HOUR);
      expect(engine.view(T0 + 2 * HOUR).rules[0]?.instances.map((i) => [i.state, Math.round(i.value! * 1000) / 1000])).toEqual([["normal", 0.6]]);
      expect(sent).toEqual([]);
      // 150 runs with 9 errors: the budget is 7.5 errors, thus the rest is -0.2.
      store.insert({ points: [runs(T0 + 3 * HOUR, "workflow.runs", 150), runs(T0 + 3 * HOUR, "workflow.run.errors", 9)] });
      await engine.tick(T0 + 3 * HOUR);
      expect(stateEvents(store)).toEqual([[3 * HOUR, "normal", "alerting"]]);
      expect(sent.map((n) => [n.rule, n.state, Math.round(n.value! * 1000) / 1000])).toEqual([["budget-spent", "alerting", -0.2]]);
      expect(engine.counts().evaluations).toMatchObject({ ok: 3, error: 0 });
    } finally {
      store.close();
    }
  });
});

describe("the faults of the alert engine", () => {
  it("records a failed delivery and goes on with the next notice and the next tick", async () => {
    const store = openStore(":memory:");
    try {
      store.insert({ points: [point(T0, 10), point(T0, 10, "billing")] });
      const rule = { ...RULE, pendingMs: 0, query: { ...RULE.query, text: "queue_depth" } };
      let calls = 0;
      const engine = alertEngine({ ...CONFIG, rules: [rule] }, () => store, {
        onNotification: () => {
          calls++;
          if (calls === 1) throw new Error("the push service answered 503");
        },
      });
      await engine.tick(T0 + MIN);
      expect(calls).toBe(2);
      expect(noticeEvents(store).map(([, op, delivery]) => [op, delivery]).sort()).toEqual([
        ["alert", "failed"],
        ["alert", "sent"],
      ]);
      const failed = events(store.db, { name: ALERT_NOTIFICATION_EVENT, sinceMs: 0, limit: 10 }).find((e) => e.attributes["otel_sink.alert.delivery"] === "failed");
      expect(failed?.attributes["otel_sink.alert.error"]).toBe("the push service answered 503");
      expect(engine.counts().notifications).toMatchObject({ alert: 1, failed: 1 });
    } finally {
      store.close();
    }
  });

  it("gives the error state and a notice for a query that cannot run, with an error span", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    const store = openStore(":memory:");
    const sent: AlertNotification[] = [];
    try {
      const rule = { ...RULE, query: { ...RULE.query, text: "sum(" } };
      const engine = alertEngine({ ...CONFIG, rules: [rule] }, () => store, { onNotification: (n) => void sent.push(n) });
      await engine.tick(T0);
      const id = instanceIdOf({ team: "core", alertname: "queue-deep" });
      expect(engine.view(T0).rules[0]?.instances).toEqual([expect.objectContaining({ instance: id, state: "error", error: expect.any(String) })]);
      expect(sent.map((n) => [n.cap.msgType, n.state])).toEqual([["alert", "error"]]);
      expect(sent[0]?.cap.headline).toMatch(/^The queue is deep: cannot run: /);
      const spans = (await capture.spans()).filter((span) => span.name === "otel_sink.alert.evaluate");
      expect(spans.map((span) => [span.attributes["otel_sink.alert.rule"], span.status.code, span.events.map((e) => e.name)])).toEqual([["queue-deep", SpanStatusCode.ERROR, ["exception"]]]);
      expect(engine.counts().evaluations).toEqual({ ok: 0, error: 1, timeout: 0, skipped: 0 });
    } finally {
      store.close();
      unregister();
    }
  });

  it("keeps the state of each firing series while the query cannot run, so no false end goes out", async () => {
    const store = openStore(":memory:");
    const sent: AlertNotification[] = [];
    try {
      store.insert({ points: [point(T0, 10)] });
      const engine = alertEngine({ ...CONFIG, rules: [{ ...RULE, pendingMs: 0 }] }, () => store, { onNotification: (n) => void sent.push(n) });
      // The fault: the table of the points is gone for one tick, so the query cannot run.
      await engine.tick(T0 + MIN);
      store.db.exec("ALTER TABLE points RENAME TO points_gone");
      await engine.tick(T0 + 2 * MIN);
      store.db.exec("ALTER TABLE points_gone RENAME TO points");
      const states = engine.view(T0 + 2 * MIN).rules[0]?.instances.map((i) => [i.labels["service"] ?? "(rule)", i.state]);
      expect(states).toEqual([
        ["api", "alerting"],
        ["(rule)", "error"],
      ]);
      expect(sent.map((n) => [n.cap.msgType, n.state])).toEqual([
        ["alert", "alerting"],
        ["alert", "error"],
      ]);
    } finally {
      store.close();
    }
  });

  it("gives nodata for a query with no series, and the store keeps no event of a log query rule that is refused", async () => {
    const store = openStore(":memory:");
    try {
      store.insert({ logs: logRows(logs([{ timeMs: T0, severity: 17, body: "boom" }])) });
      const nodata = { ...RULE, id: "nothing", query: { ...RULE.query, text: "absent_metric" } };
      const logRule: AlertRule = { ...RULE, id: "log-lines", query: { language: "logql", text: '{service="api"}' }, onError: "keep" };
      const engine = alertEngine({ rules: [nodata, logRule] }, () => store);
      await engine.tick(T0 + MIN);
      expect(engine.view(T0 + MIN).rules.map((r) => [r.rule.id, r.instances.map((i) => i.state)])).toEqual([
        ["nothing", ["nodata"]],
        ["log-lines", ["normal"]],
      ]);
      expect(engine.counts().evaluations).toEqual({ ok: 1, error: 1, timeout: 0, skipped: 0 });
    } finally {
      store.close();
    }
  });

  it("fires a LogQL metric rule on the count of error lines", async () => {
    const store = openStore(":memory:");
    try {
      store.insert({ logs: logRows(logs([{ timeMs: T0 + 10_000, severity: 17, body: "boom" }, { timeMs: T0 + 20_000, severity: 17, body: "boom" }])) });
      const rule: AlertRule = {
        id: "errors",
        title: "Errors in api",
        query: { language: "logql", text: 'sum(count_over_time({service="api"} |= "boom" [1m]))', rangeMs: MIN, stepMs: MIN },
        reduce: "max",
        condition: { op: ">=", threshold: 2 },
        pendingMs: 0,
      };
      const engine = alertEngine({ rules: [rule] }, () => store);
      await engine.tick(T0 + MIN);
      expect(engine.view(T0 + MIN).rules[0]?.instances.map((i) => [i.state, i.value])).toEqual([["alerting", 2]]);
    } finally {
      store.close();
    }
  });
});

describe("the time limits of the alert engine", () => {
  const rules = ["a", "b", "c", "d"].map((id): AlertRule => ({ ...RULE, id, pendingMs: 0 }));

  it("gives the outcome timeout to a rule that passes its time limit, and does not use its answer", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    const store = openStore(":memory:");
    try {
      store.insert({ points: [point(T0, 10)] });
      // The fake clock moves 6 s at each read: each query takes 6 s.
      let clock = 0;
      const engine = alertEngine({ rules: [rules[0]!] }, () => store, { ruleTimeoutMs: 5000, elapsed: () => (clock += 6000) });
      await engine.tick(T0 + MIN);
      expect(engine.view(T0 + MIN).rules[0]?.instances.map((i) => [i.state, i.error])).toEqual([["error", "the evaluation took 6000 ms, more than the limit of 5000 ms"]]);
      expect(engine.counts().evaluations).toEqual({ ok: 0, error: 0, timeout: 1, skipped: 0 });
      const spans = (await capture.spans()).filter((span) => span.name === "otel_sink.alert.evaluate");
      expect(spans.map((span) => [span.status.code, span.attributes["error.type"]])).toEqual([[SpanStatusCode.ERROR, "AlertTimeoutError"]]);
    } finally {
      store.close();
      unregister();
    }
  });

  it("skips the next rules when a tick passes its budget, and starts the next tick with them, so no rule starves", async () => {
    const store = openStore(":memory:");
    try {
      store.insert({ points: [point(T0, 10)] });
      // The fake clock moves 1 s at each read. A rule reads it two times, so the second rule starts past a budget of 2.5 s.
      let clock = 0;
      const engine = alertEngine({ rules }, () => store, { tickBudgetMs: 2500, elapsed: () => (clock += 1000) });
      const skipped: (readonly string[])[] = [];
      for (let n = 1; n <= 4; n++) skipped.push((await engine.tick(T0 + n * MIN)).skipped);
      expect(skipped).toEqual([
        ["b", "c", "d"],
        ["c", "d", "a"],
        ["d", "a", "b"],
        ["a", "b", "c"],
      ]);
      expect(engine.view(T0 + 4 * MIN).rules.map((r) => [r.rule.id, (r.evaluatedMs ?? 0) - T0])).toEqual([
        ["a", MIN],
        ["b", 2 * MIN],
        ["c", 3 * MIN],
        ["d", 4 * MIN],
      ]);
      expect(engine.counts().evaluations).toEqual({ ok: 4, error: 0, timeout: 0, skipped: 12 });
    } finally {
      store.close();
    }
  });

  it("gives up a delivery after its time limit, so a stuck contact point does not stop the loop", { timeout: 5000 }, async () => {
    const store = openStore(":memory:");
    try {
      store.insert({ points: [point(T0, 10), point(T0, 10, "billing")] });
      const config: AlertingConfig = {
        rules: [{ ...RULE, pendingMs: 0, query: { ...RULE.query, text: "queue_depth" } }],
        contactPoints: [
          { name: "stuck", kind: "ntfy" },
          { name: "phone", kind: "ntfy" },
        ],
        policy: { contactPoint: "phone", routes: [{ contactPoint: "stuck", continue: true }, { contactPoint: "phone" }] },
      };
      const phone: string[] = [];
      const aborted: boolean[] = [];
      const engine = alertEngine(config, () => store, {
        deliveryTimeoutMs: 50,
        onNotification: (notice, { signal }) => {
          if (notice.contactPoint === "phone") return void phone.push(String(notice.labels["service"]));
          // This contact point never answers.
          signal.addEventListener("abort", () => aborted.push(true));
          return new Promise<void>(() => undefined);
        },
      });
      const started = Date.now();
      const result = await engine.tick(T0 + MIN);
      expect(Date.now() - started).toBeLessThan(2000);
      expect(result.notifications.map((n) => n.contactPoint).sort()).toEqual(["phone", "phone", "stuck", "stuck"]);
      expect(phone.sort()).toEqual(["api", "billing"]);
      expect(aborted).toEqual([true]);
      const stuck = events(store.db, { name: ALERT_NOTIFICATION_EVENT, sinceMs: 0, limit: 10 })
        .filter((e) => e.attributes["otel_sink.alert.contact_point"] === "stuck")
        .map((e) => [e.attributes["otel_sink.alert.delivery"], e.attributes["otel_sink.alert.error"]]);
      expect(stuck.sort()).toEqual([
        ["failed", "not sent: an earlier delivery to the contact point passed its time limit in this tick"],
        ["failed", "the delivery took more than 50 ms"],
      ]);
      expect(engine.counts().notifications).toMatchObject({ alert: 2, failed: 2 });
      // The next tick goes on.
      store.insert({ points: [point(T0 + 2 * MIN, 1), point(T0 + 2 * MIN, 1, "billing")] });
      await engine.tick(T0 + 2 * MIN);
      expect(engine.view(T0 + 2 * MIN).rules[0]?.instances.map((i) => i.state)).toEqual(["normal", "normal"]);
    } finally {
      store.close();
    }
  });
});

describe("the metrics of the alert engine", () => {
  it("count the instances by state, the evaluations and the notices in the pull reading of the sink", async () => {
    const store = openStore(":memory:");
    try {
      store.insert({ points: [point(T0, 10)] });
      const engine = alertEngine({ ...CONFIG, rules: [{ ...RULE, pendingMs: 0 }] }, () => store);
      await engine.tick(T0 + MIN);
      const { readings } = await sinkMetrics(() => store, () => T0 + MIN, () => engine.counts()).readings(T0 + MIN);
      const values = new Map(readings.map((r) => [r.series, r.value]));
      expect(values.get(`${SINK_METRICS.alertInstances}{otel_sink.alert.state="alerting"}`)).toBe(1);
      expect(values.get(`${SINK_METRICS.alertInstances}{otel_sink.alert.state="pending"}`)).toBe(0);
      expect(values.get(`${SINK_METRICS.alertEvaluations}{otel_sink.alert.outcome="ok"}`)).toBe(1);
      expect(values.get(`${SINK_METRICS.alertNotifications}{otel_sink.alert.operation="alert"}`)).toBe(1);
    } finally {
      store.close();
    }
  });
});
