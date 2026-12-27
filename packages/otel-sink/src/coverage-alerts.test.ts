/** The alert rules with the language `coverage`: a broken floor of the live store gives a notice, and a stopped check gives one too. */
import { localDev } from "@mark1russell7/service";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alertEngine, alertingProblems, MAX_SERIES, ruleSeries, type AlertingConfig, type AlertNotification, type AlertRule } from "./alerting.ts";
import { type CoverageCheck, coverageCheck } from "./coverage-check.ts";
import { type CoverageFloor, type CoverageGateConfig } from "./coverage-floor.ts";
import { COVERAGE_MEASURES, type CoverageMeasure } from "./coverage-series.ts";
import { metrics, traces } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { pointRows, spanRows } from "./otlp.ts";
import { openStore, type Store } from "./store.ts";
import { startSink } from "../test/sink.test-util.ts";

const NOW = Date.UTC(2026, 11, 6, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const undo: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

const store = (): Store => {
  const opened = openStore(":memory:");
  undo.push(() => opened.close());
  return opened;
};

/** Four spans of the service api at the time `atMs`: the first `carried` spans carry the person */
const spansAt = (atMs: number, carried: number): ReturnType<typeof traces> =>
  traces([0, 1, 2, 3].map((i) => ({ trace: atMs + i, span: i + 1, startMs: atMs + i, durationMs: 1, ...(i < carried ? { attributes: { "enduser.id": "u1" } } : {}) })));

const PERSON: CoverageFloor = { service: "api", signal: "spans", key: "enduser.id", share: 0.75 };
const TRACED: CoverageFloor = { service: "api", signal: "spans", key: "trace_id", share: 1 };

const rule = (text: CoverageMeasure, threshold: number, more: Partial<AlertRule> = {}): AlertRule => ({
  id: `coverage-${text}`,
  title: `The measure ${text}`,
  query: { language: "coverage", text },
  condition: { op: ">=", threshold },
  pendingMs: 0,
  noData: "normal",
  ...more,
});
const configOf = (...rules: AlertRule[]): AlertingConfig => ({ rules, contactPoints: [{ name: "phone", kind: "ntfy" }], policy: { contactPoint: "phone" } });
const ofFloor = ({ service, signal, key }: CoverageFloor, better = "higher") => ({ part: "floor", service, signal, key, better });

describe("an alert rule on the floors of the coverage", () => {
  it("fires for the floor that breaks, and ends when the floor holds again", async () => {
    const opened = store();
    const gate: CoverageGateConfig = { floors: [PERSON, TRACED] };
    let last: CoverageCheck | null = null;
    const sent: AlertNotification[] = [];
    const engine = alertEngine(configOf(rule("break", 1)), () => opened, { coverage: () => last, onNotification: (notice) => void sent.push(notice) });
    // Before the first check, there is no series and no notice.
    await engine.tick(NOW);
    for (const [hour, carried] of [
      [0, 3],
      [2, 2],
      [4, 4],
    ] as const) {
      const at = NOW + hour * HOUR;
      opened.insert({ spans: spanRows(spansAt(at - 1000, carried)) });
      last = coverageCheck(opened.db, at, gate);
      await engine.tick(at);
    }
    const labels = { ...ofFloor(PERSON), alertname: "coverage-break" };
    expect(sent.map((notice) => [(notice.atMs - NOW) / HOUR, notice.cap.msgType, notice.labels])).toEqual([
      [2, "alert", labels],
      [4, "cancel", labels],
    ]);
  });

  it("gives one series for each floor, each limit and each overrun of the check", () => {
    const opened = store();
    opened.insert({ points: pointRows(metrics(NOW - 1000)) });
    const route: CoverageFloor = { service: "api", signal: "metrics", key: "route", share: 0, better: "lower" };
    const gate: CoverageGateConfig = {
      floors: [route, { ...route, better: "higher" }],
      budgets: [{ series: 1 }],
      limits: [{ measure: "cross_service.traces", limit: 1 }, { measure: "lost.spans", service: "api", limit: 0 }],
    };
    const check = coverageCheck(opened.db, NOW, gate);
    const series = ruleSeries(opened.db, rule("break", 1), NOW, [], check).map(({ labels, points }) => [labels, points[0]?.value]);
    expect(series).toEqual([
      [ofFloor(route, "lower"), 1],
      [ofFloor(route), 0],
      [{ part: "limit", measure: "cross_service.traces" }, 1],
      [{ part: "limit", service: "api", measure: "lost.spans" }, 0],
      ...check.overruns.map(({ service, metric }) => [{ part: "budget", service, metric }, 1]),
    ]);
  });

  it("fires on the age of a check that stopped, also when each floor holds", async () => {
    const opened = store();
    opened.insert({ spans: spanRows(spansAt(NOW - 1000, 4)) });
    const check = coverageCheck(opened.db, NOW, { floors: [PERSON] });
    const sent: AlertNotification[] = [];
    const engine = alertEngine(configOf(rule("break", 1), rule("age", 7200)), () => opened, { coverage: () => check, onNotification: (notice) => void sent.push(notice) });
    await engine.tick(NOW + HOUR);
    expect(sent).toEqual([]);
    await engine.tick(NOW + 2 * HOUR);
    expect(sent.map(({ labels, value }) => [labels, value])).toEqual([[{ alertname: "coverage-age" }, 7200]]);
  });

  it("fires on the age when no check ever succeeds, after the pending time", async () => {
    const opened = store();
    const sent: AlertNotification[] = [];
    const engine = alertEngine(configOf(rule("age", 7200, { noData: "alerting", pendingMs: 5 * MINUTE })), () => opened, { coverage: () => null, onNotification: (notice) => void sent.push(notice) });
    await engine.tick(NOW);
    await engine.tick(NOW + 4 * MINUTE);
    expect(sent).toEqual([]);
    await engine.tick(NOW + 5 * MINUTE);
    expect(sent.map(({ rule: id, state }) => [id, state])).toEqual([["coverage-age", "alerting"]]);
  });

  it("refuses an unknown measure, a sink with no gate and a check with too many series", () => {
    const words = `the text of a coverage query must be one of ${COVERAGE_MEASURES.join(", ")}`;
    expect(alertingProblems(configOf(rule("share" as CoverageMeasure, 1)), [], true)).toEqual([`rule coverage-share: ${words}`]);
    expect(alertingProblems(configOf(rule("break", 1)))).toEqual(["rule coverage-break: the sink has no gate of the coverage"]);
    expect(alertingProblems(configOf(rule("break", 1)), [], true)).toEqual([]);
    expect(() => declare({ port: 0, probePort: 0, path: ":memory:", profile: localDev, alerting: configOf(rule("break", 1)) })).toThrow("the sink has no gate of the coverage");
    const reading = { floor: PERSON, records: 1, share: 1, holds: true };
    const check: CoverageCheck = { atMs: NOW, sinceMs: NOW - HOUR, readings: Array.from({ length: MAX_SERIES + 1 }, () => reading), breaks: [], overruns: [], limits: [], limitBreaks: [] };
    expect(() => ruleSeries(store().db, rule("break", 1), NOW, [], check)).toThrow(`more than ${MAX_SERIES} series`);
  });

  it("gives a notice from the service when a sender drops a key, with no reader in between", async () => {
    const onNotification = vi.fn<(notice: AlertNotification) => void>();
    const { life, port } = await startSink({
      profile: localDev,
      path: ":memory:",
      now: () => NOW,
      coverage: { floors: [PERSON] },
      coverageCheckEverySeconds: 0.05,
      alerting: configOf(rule("break", 1)),
      alertEverySeconds: 0.05,
      onNotification,
    });
    undo.push(async () => {
      await life.shutdown("the test ended");
    });
    await fetch(`http://127.0.0.1:${String(port)}/v1/traces`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(spansAt(NOW - 1000, 1)) });
    await vi.waitFor(() => expect(onNotification.mock.calls[0]?.[0].labels).toEqual({ ...ofFloor(PERSON), alertname: "coverage-break" }), { timeout: 5000 });
  });
});
