import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { seedOf } from "@mark1russell7/rigor-generators";
import { ALERT_STATES, alertCounts, alertTimeText, isFiring, labelsText, readAlertChanges, readAlerts } from "./alerts.ts";
import { sampleAlertEvents, sampleAlerts } from "./sample-alerts.ts";

const NOW = Date.UTC(2026, 11, 21, 12);

const rule = (id: string, states: readonly string[]) => ({
  rule: { id, title: `Rule ${id}`, query: { language: "promql", text: "up" }, condition: { op: ">", threshold: 1 }, pendingMs: 300_000 },
  evaluatedMs: NOW,
  instances: states.map((state, i) => ({ instance: `${id}-${i}`, labels: { alertname: id, service: `s${i}` }, state, sinceMs: NOW - i * 1000, value: i, silencedBy: i === 0 ? ["work"] : [] })),
});

describe("the model of the alerts tab", () => {
  it("reads the rules, puts the worst state first, and counts the parts with no id or state", () => {
    const record = readAlerts({
      rules: [rule("calm", ["normal"]), rule("hot", ["alerting", "pending"]), { rule: {} }, rule("bad", ["unknown-state", "error"])],
      silences: [{ id: "work", matchers: [{ label: "team", op: "=", value: "core" }], startsMs: NOW - 1, endsMs: NOW + 1, active: true }, { id: "no-time" }],
      contactPoints: [{ name: "phone", kind: "ntfy" }, { kind: "x" }],
    })!;
    expect(record.rules.map((r) => [r.id, r.state, r.instances.map((i) => i.state)])).toEqual([
      ["bad", "error", ["error"]],
      ["hot", "alerting", ["alerting", "pending"]],
      ["calm", "normal", ["normal"]],
    ]);
    expect(record.rules[1]?.condition).toBe("last > 1 for 5 min");
    expect(record.silences).toEqual([{ id: "work", comment: "", matchers: 'team="core"', startsMs: NOW - 1, endsMs: NOW + 1, active: true, createdBy: undefined }]);
    expect(record.contactPoints).toEqual([{ name: "phone", kind: "ntfy" }]);
    expect(alertCounts(record)).toEqual({ firing: 2, pending: 1, silenced: 1, unknown: 0 });
    expect([record.unread, record.rules.map((r) => r.unread)]).toEqual([1, [1, 0, 0]]);
    expect(readAlerts({ rules: [], silences: [], contactPoints: [] })).toEqual({ rules: [], unread: 0, silences: [], contactPoints: [] });
  });

  it("gives no record for an answer of another shape, because it is not a sink with no rule", () => {
    expect([readAlerts(null), readAlerts({}), readAlerts([]), readAlerts({ rules: "none" })]).toEqual([undefined, undefined, undefined, undefined]);
    expect([readAlertChanges({ rows: [] }), readAlertChanges(null)]).toEqual([undefined, undefined]);
    expect(readAlertChanges([])).toEqual([]);
  });

  it("gives a rule the state unknown when no readable instance fires and it cannot tell the others", () => {
    const calm = { ...rule("calm", []), evaluatedMs: 1 };
    const fresh = { ...rule("fresh", []), evaluatedMs: null };
    const record = readAlerts({ rules: [calm, fresh, rule("odd", ["normal", "burning"]), rule("late", ["pending", "burning"]), rule("fires", ["burning", "alerting"]), rule("waits", ["pending"])] })!;
    expect(record.rules.map((one) => [one.id, one.state, one.unread])).toEqual([
      ["fires", "alerting", 1],
      ["fresh", "unknown", 0],
      ["odd", "unknown", 1],
      ["late", "unknown", 1],
      ["waits", "pending", 0],
      ["calm", "normal", 0],
    ]);
    expect(alertCounts(record)).toEqual({ firing: 1, pending: 2, silenced: 0, unknown: 3 });
  });

  it("counts each row one time, and never tells that a rule with a hidden instance is normal", () => {
    const state = fc.oneof(fc.constantFrom<string>(...ALERT_STATES), fc.constantFrom("burning", ""));
    const rows = fc.array(fc.oneof({ weight: 4, arbitrary: fc.array(state, { maxLength: 5 }) }, { weight: 1, arbitrary: fc.constant(undefined) }), { maxLength: 8 });
    fc.assert(
      fc.property(rows, (given) => {
        const record = readAlerts({ rules: given.map((states, i) => (states === undefined ? { rule: {} } : rule(`r${i}`, states))) })!;
        expect(record.rules.length + record.unread).toBe(given.length);
        for (const one of record.rules) {
          const states = given[Number(one.id.slice(1))]!;
          expect(one.instances.length + one.unread).toBe(states.length);
          expect(one.state === "normal").toBe(states.every((each) => each === "normal"));
          // The worst readable state always shows when it fires, with or without a hidden instance.
          const worst = one.instances[0]?.state;
          if (worst !== undefined && isFiring(worst)) expect(one.state).toBe(worst);
          else expect(one.state === "unknown").toBe(one.unread > 0);
        }
      }),
      { seed: seedOf("alert records unread"), numRuns: 200 },
    );
  });

  it("reads the state history from the events, and skips an event with no rule", () => {
    const changes = readAlertChanges([
      { timeMs: NOW, attributes: { "otel_sink.alert.rule": "hot", "otel_sink.alert.instance": "i", "otel_sink.alert.previous": "pending", "otel_sink.alert.state": "alerting", "otel_sink.alert.value": 7 } },
      { timeMs: NOW, attributes: { "otel_sink.alert.state": "normal" } },
    ]);
    expect(changes).toEqual([{ timeMs: NOW, rule: "hot", instance: "i", from: "pending", to: "alerting", value: 7 }]);
  });

  it("gives the texts of durations and labels", () => {
    expect([-5000, 0, 45_000, 60_000, 300_000, 3_600_000, 5_400_000, 86_400_000, 90_061_000].map(alertTimeText)).toEqual(["0 s", "0 s", "45 s", "1 min", "5 min", "1 h", "1 h 30 min", "1 day", "1 day 1 h"]);
    expect(labelsText({ alertname: "a", team: "core", service: "api" })).toBe('service="api", team="core"');
    // As in the engine of the sink, a rule with no data sends notices, so the tab counts it as firing.
    expect((["error", "alerting", "recovering", "nodata", "pending", "normal"] as const).filter(isFiring)).toEqual(["error", "alerting", "recovering", "nodata"]);
  });

  it("reads the sample answers of the demo page", () => {
    const record = readAlerts(sampleAlerts(NOW))!;
    expect(record.rules.map((r) => [r.id, r.state])).toEqual([
      ["checkout-errors", "alerting"],
      ["queue-deep", "pending"],
      ["slow-search", "normal"],
    ]);
    expect(alertCounts(record)).toEqual({ firing: 1, pending: 1, silenced: 1, unknown: 0 });
    const params = { name: "otel_sink.alert.state", since: NOW - 3_600_000, until: NOW };
    expect(readAlertChanges(sampleAlertEvents(NOW, params))?.map((c) => c.to)).toEqual(["pending", "alerting", "pending", "normal"]);
    expect(sampleAlertEvents(NOW, { name: "deploy.*" })).toEqual([]);
  });
});
