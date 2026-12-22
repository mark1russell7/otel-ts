import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { revivedRecord, staleMarkRecord, toOtlpLogs, type PageHealthRecord } from "@mark1russell7/otel-ts/page-health";
import { describe, expect, it } from "vitest";
import { declare } from "./index.ts";
import type { LogView } from "./query.ts";

/** This function gives a free TCP port of the loopback interface. */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const NOW = Date.UTC(2026, 11, 2, 9);
const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

/** The live mark of page-lifecycle-tracker, as the records of the entry take it */
type LiveMark = Parameters<typeof revivedRecord>[0];

const mark = (id: string, state: LiveMark["state"], beat = NOW - 30_000): LiveMark => ({
  v: 1,
  id,
  path: "/map",
  start: NOW - 60_000,
  beat,
  state,
  sample: { domNodes: 1200 },
  actions: ["zoom", "pan"],
});

/** The records of one page: an error, a crash of the load before, a hang, a discard and a retraction */
const records = (): PageHealthRecord[] => [
  {
    event: "otel_ts.page.error",
    timeMs: NOW - 4000,
    basis: "unhandledrejection",
    path: "/map",
    loadId: "load-2",
    traceId: TRACE,
    spanId: SPAN,
    error: {
      format: "otel-ts.error/1",
      id: "rec-1",
      at: new Date(NOW - 4000).toISOString(),
      name: "TypeError",
      message: "tiles is undefined",
      causes: [{ name: "TypeError", message: "tiles is undefined" }],
      traceId: TRACE,
      spanId: SPAN,
      context: {},
      attributes: { "url.path": "/map" },
    },
  },
  staleMarkRecord({ verdict: "crash", basis: "same-tab", probe: "lock", mark: mark("load-1", "visible"), age: 30_000 }, NOW - 3000),
  staleMarkRecord({ verdict: "hang", basis: "other-tab", probe: "ping", mark: mark("load-0", "visible", NOW - 20_000), age: 18_000 }, NOW - 2000),
  staleMarkRecord({ verdict: "discard", basis: "wasDiscarded", probe: "lock", mark: mark("load-3", "hidden", NOW - 50_000), age: 48_500 }, NOW - 1500),
  revivedRecord(mark("load-1", "visible"), NOW - 1000),
];

describe("the records of @mark1russell7/otel-ts/page-health in the sink", () => {
  it("go in through POST /v1/logs and come out of GET /api/events?name=otel_ts.page.*", async () => {
    const port = await freePort();
    const probePort = await freePort();
    const life = await declare({ port, probePort, profile: localDev, path: ":memory:", now: () => NOW }).run({ process: embeddedProcess() });
    const url = (path: string) => `http://127.0.0.1:${port}${path}`;
    try {
      const body = toOtlpLogs(records(), { "service.name": "web" });
      const sent = await fetch(url("/v1/logs"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(sent.status).toBe(200);

      const found = (await (await fetch(url("/api/events?name=otel_ts.page.*"))).json()) as LogView[];
      // the newest first: the time of a crash, a discard or a hang is the last beat of its mark
      expect(found.map((event) => [event.eventName, event.severity, event.service, event.timeMs])).toEqual([
        ["otel_ts.page.crash.retracted", 9, "web", NOW - 1000],
        ["otel_ts.page.error", 17, "web", NOW - 4000],
        ["otel_ts.page.hang", 13, "web", NOW - 20_000],
        ["otel_ts.page.crash", 17, "web", NOW - 30_000],
        ["otel_ts.page.discard", 13, "web", NOW - 50_000],
      ]);
      const byName = new Map(found.map((event) => [event.eventName, event]));
      const error = byName.get("otel_ts.page.error");
      expect([error?.body, error?.traceId, error?.spanId]).toEqual(["TypeError: tiles is undefined", TRACE, SPAN]);
      expect(error?.attributes).toMatchObject({
        "otel_ts.page.health.basis": "unhandledrejection",
        "url.path": "/map",
        "otel_ts.page.load.id": "load-2",
        "exception.type": "TypeError",
        "exception.message": "tiles is undefined",
        "otel_ts.error.record.id": "rec-1",
      });
      expect(byName.get("otel_ts.page.crash")?.attributes).toMatchObject({
        "otel_ts.page.health.basis": "same-tab",
        "otel_ts.page.health.probe": "lock",
        "otel_ts.page.health.age_ms": 30_000,
        "otel_ts.page.load.start_ms": NOW - 60_000,
        "otel_ts.page.load.id": "load-1",
        "otel_ts.page.state": "visible",
        "otel_ts.page.sample.domNodes": 1200,
        "otel_ts.page.actions": ["zoom", "pan"],
      });
      expect(byName.get("otel_ts.page.discard")?.attributes).toMatchObject({ "otel_ts.page.health.basis": "wasDiscarded", "otel_ts.page.state": "hidden" });
      expect(byName.get("otel_ts.page.crash.retracted")?.attributes).toMatchObject({ "otel_ts.page.health.basis": "revived", "otel_ts.page.load.id": "load-1" });

      // one event name, exactly
      const crashes = (await (await fetch(url("/api/events?name=otel_ts.page.crash"))).json()) as LogView[];
      expect(crashes.map((event) => event.eventName)).toEqual(["otel_ts.page.crash"]);
    } finally {
      await life.shutdown("the test ended");
    }
    expect(await life.done).toBe(0);
    expect(life.errors).toEqual([]);
  });
});
