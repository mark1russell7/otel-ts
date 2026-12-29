// @vitest-environment happy-dom
/**
 * The tests of the state of a sink that is too old: the reader of its error, the plain state of each tab and each saved
 * view, and the telemetry of the refused draw. Each tab test uses the error as the page of the site gives it: a code
 * and a message, with no other field.
 */
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SavedView, SinkQuery, SinkRoute, TabId } from "./model.ts";
import { mount } from "./mount.tsx";
import { sampleQuery } from "./sample.ts";
import { errorTypeOf } from "./telemetry.ts";
import { SINK_TOO_OLD, tooOldOf, UPGRADE_STEPS } from "./too-old.ts";
import { stubLayout } from "../test/dom-stubs.ts";

const NOW = Date.UTC(2026, 11, 22, 12);
const SEED = seedOf("otel-sink-ui/too-old");
const NEEDS = "0.4.12";

const message = (needs: string): string => `The sink is older than version ${needs}, the first version with the route GET /api/profiles. To upgrade the sink, run "${UPGRADE_STEPS[0]}", then "${UPGRADE_STEPS[1]}".`;

/** The error as a page of the site gives it: the code and the problems, and the version only in the message */
const siteError = (): Error => Object.assign(new Error(message(NEEDS)), { problems: [message(NEEDS)], code: SINK_TOO_OLD });

describe("the error of a sink that is too old", () => {
  const version = fc.tuple(fc.nat(99), fc.nat(99), fc.nat(99)).map((parts) => parts.join("."));

  it("gives the version from the field, the attribute of the record or the message", () => {
    fc.assert(
      fc.property(version, (needs) => {
        expect(tooOldOf({ code: SINK_TOO_OLD, needs, message: "" })).toEqual({ needs });
        expect(tooOldOf({ code: SINK_TOO_OLD, attributes: { "sink.version.needed": needs } })).toEqual({ needs });
        expect(tooOldOf({ code: SINK_TOO_OLD, record: { attributes: { "sink.version.needed": needs } }, message: "" })).toEqual({ needs });
        expect(tooOldOf(Object.assign(new Error(message(needs)), { code: SINK_TOO_OLD }))).toEqual({ needs });
      }),
      { seed: SEED },
    );
  });

  it("gives no version when the error has none, and nothing for each other error", () => {
    expect(tooOldOf({ code: SINK_TOO_OLD, needs: "new", message: "The sink is old." })).toEqual({ needs: undefined });
    fc.assert(
      fc.property(fc.anything(), (value) => {
        expect(tooOldOf(value)).toBeUndefined();
      }),
      { seed: SEED },
    );
    expect(tooOldOf(new Error(message(NEEDS)))).toBeUndefined();
    expect(errorTypeOf(siteError())).toBe(SINK_TOO_OLD);
    expect(errorTypeOf(new TypeError("no"))).toBe("TypeError");
  });
});

let unmount = (): void => {};
beforeAll(() => {
  stubLayout(1000);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  act(() => unmount());
  document.body.replaceChildren();
});

interface TabCase {
  readonly tab: TabId;
  readonly saved?: SavedView;
  readonly logql?: string;
  readonly promql?: string;
  readonly traceql?: string;
  readonly trace?: string;
  /** The routes that the old sink does not have */
  readonly routes: readonly SinkRoute[];
  /** The name in the state */
  readonly name: string;
}

const CASES: readonly TabCase[] = [
  { tab: "logs", routes: ["logs", "logs/page"], name: "Logs" },
  { tab: "logs", logql: '{service="api"}', routes: ["logql"], name: "Logs" },
  { tab: "traces", routes: ["traces", "traces/page"], name: "Traces" },
  { tab: "traces", trace: "0af7651916cd43dd8448eb211c80319c", routes: ["trace"], name: "Trace" },
  { tab: "traces", traceql: "{ status = error }", routes: ["traceql"], name: "TraceQL" },
  { tab: "traces", saved: "shape", routes: ["trace-shape/ratchet"], name: "Trace shape" },
  { tab: "traces", saved: "coverage", routes: ["coverage/floors"], name: "Coverage" },
  { tab: "traces", saved: "service-graph", routes: ["service-graph"], name: "Service graph" },
  { tab: "metrics", promql: "up", routes: ["promql"], name: "Metrics" },
  { tab: "metrics", routes: ["names"], name: "The list of metric names" },
  { tab: "profiles", routes: ["flame"], name: "Profiles" },
  { tab: "alerts", routes: ["alerts"], name: "Alerts" },
];

const open = async ({ routes, name: _, ...options }: TabCase, error: () => Error): Promise<HTMLElement> => {
  const sample = sampleQuery(NOW);
  const query: SinkQuery = (route, params) => (routes.includes(route) ? Promise.reject(error()) : sample(route, params));
  const element = document.createElement("div");
  document.body.append(element);
  await act(async () => {
    unmount = mount(element, { query, now: () => NOW, range: "1h", ...options });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  return element;
};

describe("each tab on a sink that is too old", { timeout: 20_000 }, () => {
  it.each(CASES)("shows the plain state of $name for $routes", async (one) => {
    const root = await open(one, siteError);
    const states = [...root.querySelectorAll<HTMLElement>('[data-testid="too-old"]')];
    expect(states.map((state) => state.dataset["needs"])).toEqual([NEEDS]);
    expect(states[0]?.querySelector("strong")?.textContent).toBe(`${one.name} needs otel-sink ${NEEDS} or newer`);
    expect([...(states[0]?.querySelectorAll("li") ?? [])].map((step) => step.textContent)).toEqual(UPGRADE_STEPS);
    // The sentence of the problem does not show next to the state.
    expect(root.textContent).not.toContain("The sink is older than version");
  });

  it.each(CASES)("keeps the problem text of $name for each other error", async (one) => {
    const root = await open(one, () => new Error("the disk is full"));
    expect(root.querySelector('[data-testid="too-old"]')).toBeNull();
    expect(root.textContent).toContain("the disk is full");
  });

  it("covers each tab of the page", async () => {
    const root = await open(CASES[0] as TabCase, siteError);
    const tabs = [...root.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.toLowerCase());
    expect(tabs.length).toBeGreaterThan(0);
    expect(tabs.filter((tab) => !CASES.some((one) => one.tab === tab))).toEqual([]);
  });

  it("gives the draw and the query the error type of the code", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      await open({ tab: "profiles", routes: ["flame"], name: "Profiles" }, siteError);
      const failed = (await capture.spans()).filter((span) => span.attributes["error.type"] !== undefined);
      expect(new Set(failed.map((span) => span.name))).toEqual(new Set(["draw flame graph", "sink flame"]));
      expect(new Set(failed.map((span) => span.attributes["error.type"]))).toEqual(new Set([SINK_TOO_OLD]));
      expect(new Set((await capture.logRecords()).map((record) => record.attributes["error.type"]))).toEqual(new Set([SINK_TOO_OLD]));
      const points = (await capture.metricPoints()).filter((point) => point.attributes["error.type"] !== undefined);
      expect(new Set(points.map((point) => point.attributes["error.type"]))).toEqual(new Set([SINK_TOO_OLD]));
    } finally {
      unregister();
      await capture.shutdown();
    }
  });
});
