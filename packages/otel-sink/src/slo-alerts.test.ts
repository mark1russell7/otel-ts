/** The alert rules with the language `slo`: an alert starts from a burn of an error budget, and no loop of a reader is necessary. */
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { localDev } from "@mark1russell7/service";
import { describe, expect, it } from "vitest";
import { alertEngine, alertingProblems, ruleSeries, SLO_MEASURES, type AlertingConfig, type AlertNotification, type AlertRule, type SloMeasure } from "./alerting.ts";
import { logs, type LogSpec } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { logRows } from "./otlp.ts";
import { DEFAULT_RETENTION, type RetentionRules } from "./retention.ts";
import { FAST_BURN, type Slo } from "./slo.ts";
import { openStore } from "./store.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 2, 16);
const RULES: RetentionRules = { ...DEFAULT_RETENTION, events: [{ pattern: "check.*", maxAgeMs: 9 * DAY, maxBytes: 1_000_000 }] };

const slo = (id: string): Slo => ({
  id,
  service: "api",
  objective: 0.999,
  windowMs: 7 * DAY,
  indicator: { kind: "flips", event: "check.flip", subject: { key: "check", value: id }, state: { key: "state", up: "up" } },
  reported: { event: "check.window", where: [{ key: "check", value: id }], share: "share" },
});
const SLOS = [slo("send"), slo("read")];
const flip = (check: string, timeMs: number, state: "up" | "down"): LogSpec => ({ timeMs, severity: 9, body: state, eventName: "check.flip", attributes: { check, state } });
const report = (check: string, timeMs: number, share: number): LogSpec => ({ timeMs, severity: 9, body: "share", eventName: "check.window", attributes: { check }, values: { share } });

const rule = (text: SloMeasure, threshold: number, more: Partial<AlertRule> = {}): AlertRule => ({
  id: `slo-${text}`,
  title: `The measure ${text}`,
  query: { language: "slo", text },
  condition: { op: ">=", threshold },
  pendingMs: 0,
  noData: "normal",
  severity: "severe",
  ...more,
});
const configOf = (...rules: AlertRule[]): AlertingConfig => ({ rules, contactPoints: [{ name: "phone", kind: "ntfy" }], policy: { contactPoint: "phone" } });

const storeWith = (specs: readonly LogSpec[]) => {
  const store = openStore(":memory:", { rules: RULES });
  store.insert({ logs: logRows(logs(specs)) });
  return store;
};

describe("an alert rule on the error budgets", () => {
  it("fires for the SLO with a fast burn, and ends after the check is up again", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    const store = storeWith([flip("send", NOW - 8 * DAY, "up"), flip("send", NOW, "down"), flip("read", NOW - 8 * DAY, "up")]);
    const sent: AlertNotification[] = [];
    try {
      const engine = alertEngine(configOf(rule("burn.fast", FAST_BURN)), () => store, { slos: SLOS, onNotification: (notice) => void sent.push(notice) });
      await engine.tick(NOW);
      expect(sent).toEqual([]);
      // 1 minute of down time is 1.4 percent of the bad share of 1 h: a burn rate of 16.7.
      await engine.tick(NOW + MINUTE);
      store.insert({ logs: logRows(logs([flip("send", NOW + MINUTE, "up")])) });
      await engine.tick(NOW + 7 * MINUTE);
      expect(sent.map((notice) => [notice.atMs - NOW, notice.cap.msgType, notice.labels])).toEqual([
        [MINUTE, "alert", { slo: "send", service: "api", alertname: "slo-burn.fast" }],
        [7 * MINUTE, "cancel", { slo: "send", service: "api", alertname: "slo-burn.fast" }],
      ]);
      expect(sent[0]?.value).toBeCloseTo(1 / 60 / 0.001, 6);
      expect(engine.view(NOW + 7 * MINUTE).rules[0]?.instances.map((one) => one.labels["slo"]).sort()).toEqual(["read", "send"]);
      const spans = (await capture.spans()).filter((span) => span.name === "otel_sink.alert.evaluate");
      expect(spans.map((span) => span.attributes["otel_sink.alert.series"])).toEqual([2, 2, 2]);
    } finally {
      store.close();
      unregister();
    }
  });

  it("fires when the reported share is more than 0.0005 from the share of the sink", async () => {
    const store = storeWith([flip("send", NOW - 9 * DAY, "up"), flip("read", NOW - 9 * DAY, "up"), report("send", NOW - MINUTE, 0.9994), report("read", NOW - MINUTE, 0.9996)]);
    const sent: AlertNotification[] = [];
    try {
      const gate = rule("difference", 0.0005, { condition: { op: ">", threshold: 0.0005 } });
      const engine = alertEngine(configOf(gate), () => store, { slos: SLOS, onNotification: (notice) => void sent.push(notice) });
      await engine.tick(NOW);
      expect(sent.map((notice) => [notice.labels["slo"], notice.cap.msgType])).toEqual([["send", "alert"]]);
      expect(sent[0]?.value).toBeCloseTo(0.0006, 12);
    } finally {
      store.close();
    }
  });

  it("gives one series for each SLO with a measure, for each measure", () => {
    const store = storeWith([flip("send", NOW - 8 * DAY, "up"), flip("send", NOW - 20 * MINUTE, "down"), flip("send", NOW - 10 * MINUTE, "up")]);
    try {
      const values = Object.fromEntries(SLO_MEASURES.map((text) => [text, ruleSeries(store.db, rule(text, 1), NOW, SLOS).map((one) => [one.labels["slo"], one.points[0]?.value])]));
      // The fast burn takes the smaller rate of 1 h and 5 min, and the slow burn the smaller rate of 6 h and 30 min.
      expect(values).toEqual({
        "burn.fast": [["send", 0]],
        "burn.slow": [["send", expect.closeTo(10 / 360 / 0.001, 6)]],
        spent: [["send", expect.closeTo((10 * MINUTE) / (7 * DAY) / 0.001, 9)]],
        difference: [],
      });
    } finally {
      store.close();
    }
  });
});

describe("the problems of a rule on the error budgets", () => {
  it("refuses an unknown measure, a sink with no SLOs and a difference with no reported share", () => {
    const { reported: _reported, ...plain } = slo("send");
    expect(alertingProblems(configOf(rule("burn.fast", 1), rule("difference", 1)), SLOS)).toEqual([]);
    expect(alertingProblems(configOf(rule("burn.fast", 1)))).toEqual(["rule slo-burn.fast: the sink has no SLOs"]);
    expect(alertingProblems(configOf(rule("difference", 1)), [plain])).toEqual(["rule slo-difference: no SLO has a reported share"]);
    expect(alertingProblems(configOf(rule("burn" as SloMeasure, 1)), SLOS)).toEqual(["rule slo-burn: the text of an slo query must be one of burn.fast, burn.slow, spent, difference"]);
  });

  it("gets the SLOs of the declaration of the sink", () => {
    const options = { port: 0, probePort: 0, profile: localDev, path: ":memory:", rules: RULES, alerting: configOf(rule("burn.slow", 6)) };
    expect(() => declare(options)).toThrow(/the sink has no SLOs/);
    expect(() => declare({ ...options, slos: SLOS })).not.toThrow();
  });
});
