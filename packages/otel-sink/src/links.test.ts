import { embeddedProcess, localDev } from "@mark1russell7/service";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freePort, logs, metrics, nanos, traceId, traces } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { LINK_WINDOW_MS, LINKS, LINK_SIGNALS, linkTarget, type Link, type RecordOf, type LinkSignal } from "./links.ts";
import type { ProfilesExport } from "./profile-otlp.ts";
import type { ProfileView } from "./profiles.ts";
import type { LogView, PointView, SpanView } from "./query.ts";

const NOW = Date.UTC(2026, 11, 2, 18);

/** One CPU profile of the service api: one stack of one function, in a capture of 10 s */
const cpuProfile = (timeMs: number): ProfilesExport => ({
  dictionary: {
    stringTable: ["", "cpu", "nanoseconds", "work"],
    functionTable: [{}, { nameStrindex: 3 }],
    locationTable: [{}, { lines: [{ functionIndex: 1, line: 1 }] }],
    stackTable: [{}, { locationIndices: [1] }],
  },
  resourceProfiles: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
      scopeProfiles: [{ profiles: [{ sampleType: { typeStrindex: 1, unitStrindex: 2 }, timeUnixNano: nanos(timeMs), durationNano: nanos(10_000), samples: [{ stackIndex: 1, values: [1_000_000] }] }] }],
    },
  ],
});

describe("the matrix of the links", () => {
  it("has one link for each ordered pair of two signals", () => {
    const pairs = LINKS.map((link) => `${link.from}>${link.to}`);
    const expected = LINK_SIGNALS.flatMap((from) => LINK_SIGNALS.filter((to) => to !== from).map((to) => `${from}>${to}`));
    expect(new Set(pairs)).toEqual(new Set(expected));
    expect(pairs).toHaveLength(12);
  });

  it("gives a reason for each missing link, and none for a live link", () => {
    for (const link of LINKS) expect([link.state, link.reason === null]).toEqual([link.state, link.state === "live"]);
  });

  it("holds the live links: all 12, and only traces and profiles wait on an exact key", () => {
    expect(LINKS.filter((link) => link.state === "live")).toHaveLength(12);
    expect(LINKS.filter((link) => link.exact !== undefined).map((link) => `${link.from}>${link.to}:${link.exact?.key ?? ""}`)).toEqual(["traces>profiles:span id on sample", "profiles>traces:span id on sample"]);
  });
});

/**
 * The gate of the links: the sink takes OTLP JSON of each signal, and the test follows each live link from a record
 * through the API. Each live link must reach its target record. A new live link without a case here fails the test.
 */
describe("the gate of the live links", () => {
  let port = 0;
  let life: Awaited<ReturnType<ReturnType<typeof declare>["run"]>> | undefined;
  const get = async <T,>(path: string): Promise<T> => {
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`);
    expect(response.status, path).toBe(200);
    return (await response.json()) as T;
  };

  beforeAll(async () => {
    port = await freePort();
    life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => NOW }).run({ process: embeddedProcess() });
    const post = (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${String(port)}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    // The trace 1 of the service api has a log and a metric point near it. The trace 2 of the service other has neither.
    await post("/v1/traces", traces([
      { trace: 1, span: 1, startMs: NOW - 10_000, durationMs: 300, name: "GET /orders" },
      { trace: 2, span: 1, startMs: NOW - 10_000, durationMs: 300, name: "GET /other", service: "other" },
    ]));
    await post("/v1/logs", logs([{ timeMs: NOW - 9_900, severity: 13, body: "the order is slow", trace: 1 }]));
    await post("/v1/metrics", metrics(NOW - 5_000));
    expect((await post("/v1development/profiles", cpuProfile(NOW - 12_000))).status).toBe(200);
  });

  afterAll(async () => {
    await life?.shutdown("the test ended");
  });

  /** The record of each signal that each link starts from */
  const source = async (signal: LinkSignal): Promise<RecordOf[LinkSignal]> => {
    if (signal === "traces") return (await get<SpanView[]>("/api/slowest?service=api&since=0"))[0] as SpanView;
    if (signal === "profiles") return (await get<ProfileView[]>("/api/profiles?since=0"))[0] as ProfileView;
    if (signal === "logs") return (await get<LogView[]>("/api/logs?since=0"))[0] as LogView;
    return (await get<PointView[]>("/api/points?name=*&since=0"))[0] as PointView;
  };

  /** This function tells if the answer of a target holds the target record of the fixture. */
  const reaches = (to: LinkSignal, answer: unknown): boolean => {
    if (to === "traces") {
      const spans = Array.isArray(answer) ? (answer as SpanView[]) : (answer as { spans: SpanView[] }).spans;
      return spans.some((span) => span.traceId === traceId(1));
    }
    if (to === "logs") {
      const records = Array.isArray(answer) ? (answer as LogView[]) : (answer as { logs: LogView[] }).logs;
      return records.some((record) => record.body === "the order is slow");
    }
    if (to === "profiles") return (answer as ProfileView[]).some((profile) => profile.service === "api");
    return (answer as PointView[]).some((point) => point.metric === "requests");
  };

  for (const link of LINKS.filter((each) => each.state === "live")) {
    it(`follows ${link.from} to ${link.to} by ${link.key}`, async () => {
      const target = linkTarget(link as Link & { from: LinkSignal }, await source(link.from));
      expect(target).not.toBeNull();
      expect(reaches(link.to, await get(target as string))).toBe(true);
    });
  }

  it("does not reach the records of another service by resource and time", async () => {
    const other = (await get<SpanView[]>("/api/slowest?service=other&since=0"))[0] as SpanView;
    const link = LINKS.find((each) => each.from === "traces" && each.to === "metrics") as Link & { from: "traces" };
    expect(await get<PointView[]>(linkTarget(link, other) as string)).toEqual([]);
  });

  it("gives no target for a missing link, or for a log with no trace id", () => {
    const missing: Link & { from: "logs" } = { from: "logs", to: "traces", key: "trace id", precision: "exact", state: "missing", reason: "a test" };
    expect(linkTarget(missing, { traceId: traceId(1) } as LogView)).toBeNull();
    const toTraces = LINKS.find((each) => each.from === "logs" && each.to === "traces") as Link & { from: "logs" };
    expect(linkTarget(toTraces, { traceId: null } as LogView)).toBeNull();
  });

  it("gives the window of a link by resource and time around the record", () => {
    const link = LINKS.find((each) => each.from === "traces" && each.to === "logs" && each.key === "trace id");
    expect(link?.precision).toBe("exact");
    const toLogs = LINKS.find((each) => each.from === "metrics" && each.to === "logs") as Link & { from: "metrics" };
    const point = { timeMs: NOW, service: "api" } as PointView;
    expect(linkTarget(toLogs, point)).toBe(`/api/logs?service=api&since=${String(NOW - LINK_WINDOW_MS)}&until=${String(NOW + LINK_WINDOW_MS)}&limit=1000`);
  });

  it("starts the window of a profile before its capture and ends it after the capture", () => {
    const link = LINKS.find((each) => each.from === "profiles" && each.to === "logs") as Link & { from: "profiles" };
    const profile = { timeMs: NOW, durationMs: 10_000, service: "api" } as ProfileView;
    expect(linkTarget(link, profile)).toBe(`/api/logs?service=api&since=${String(NOW - LINK_WINDOW_MS)}&until=${String(NOW + 10_000 + LINK_WINDOW_MS)}&limit=1000`);
  });

  it("serves the matrix at GET /api/links", async () => {
    expect(await get<Link[]>("/api/links")).toEqual(LINKS);
  });

  it("refuses an end before the start, and a bad severity", async () => {
    for (const path of ["/api/logs?since=10&until=5", "/api/logs?severity=0", "/api/slowest?since=10&until=abc"]) {
      expect((await fetch(`http://127.0.0.1:${String(port)}${path}`)).status, path).toBe(400);
    }
  });
});
