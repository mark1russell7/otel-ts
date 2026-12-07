import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import type { ProfilesExport } from "../../src/otlp-json.js";
import {
  captureCpuProfile,
  cpuProfileToOtlp,
  postProfiles,
  profilesEndpoint,
  profilesHeaders,
  startNodeProfiles,
} from "../../src/node-profile.js";

/** A CPU-bound function with a name that the samples must show */
function spinForProfile(ms: number): number {
  const end = performance.now() + ms;
  let sum = 0;
  while (performance.now() < end) sum += Math.sqrt(sum + 1);
  return sum;
}

/** Spin in steps of 20 ms for `ms` ms, with a turn of the event loop between the steps, so the timers of a capture fire */
async function spinWithTurns(ms: number): Promise<void> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    spinForProfile(20);
    await nextTurn();
  }
}

/** The names of the functions of the samples of `body` */
function sampledFunctions(body: ProfilesExport): Set<string> {
  const dictionary = body.dictionary ?? {};
  const strings = dictionary.stringTable ?? [];
  const names = new Set<string>();
  for (const sample of body.resourceProfiles?.[0]?.scopeProfiles?.[0]?.profiles?.[0]?.samples ?? []) {
    for (const location of dictionary.stackTable?.[sample.stackIndex ?? 0]?.locationIndices ?? []) {
      for (const line of dictionary.locationTable?.[location]?.lines ?? []) {
        names.add(strings[dictionary.functionTable?.[line.functionIndex ?? 0]?.nameStrindex ?? 0] ?? "");
      }
    }
  }
  return names;
}

describe("captureCpuProfile", () => {
  it("captures the samples of a CPU-bound function", async () => {
    const capturing = captureCpuProfile({ durationMs: 300, intervalUs: 1000 });
    await spinWithTurns(400);
    const capture = await capturing;
    const body = cpuProfileToOtlp(capture.profile, { startTimeMs: capture.startTimeMs, intervalUs: capture.intervalUs });

    expect(sampledFunctions(body)).toContain("spinForProfile");
    expect(capture.intervalUs).toBe(1000);
    expect(Math.abs(capture.startTimeMs - Date.now())).toBeLessThan(10_000);
  });

  it("ends early at an abort of its signal", async () => {
    const abort = new AbortController();
    const started = performance.now();
    const capturing = captureCpuProfile({ durationMs: 60_000, signal: abort.signal });
    setTimeout(() => abort.abort(), 50);
    const capture = await capturing;

    expect(performance.now() - started).toBeLessThan(5_000);
    expect(capture.profile.nodes.length).toBeGreaterThan(0);
  });
});

describe("startNodeProfiles", () => {
  it("sends each capture with the resource of the service, and sends the last capture at the stop", async () => {
    const bodies: ProfilesExport[] = [];
    const profiles = startNodeProfiles({
      serviceName: "test-service",
      resource: { "service.instance.id": "a1" },
      // Each window is 250 ms, as long as the window of the first test. A window of 100 ms on a busy runner of CI gave no
      // sample of spinForProfile (main of 2026-12-07).
      windowMs: 250,
      everyMs: 300,
      intervalUs: 1000,
      env: {},
      send: async (body) => {
        bodies.push(body);
      },
    });
    expect(profiles).toBeDefined();
    await spinWithTurns(800);
    await profiles?.stop();
    const sent = bodies.length;
    await spinWithTurns(300);

    expect(sent).toBeGreaterThanOrEqual(2);
    expect(bodies).toHaveLength(sent);
    const attributes = bodies[0]?.resourceProfiles?.[0]?.resource?.attributes ?? [];
    expect(attributes).toContainEqual({ key: "service.name", value: { stringValue: "test-service" } });
    expect(attributes).toContainEqual({ key: "service.instance.id", value: { stringValue: "a1" } });
    expect(attributes).toContainEqual({ key: "process.pid", value: { intValue: String(process.pid) } });
    expect(bodies.some((body) => sampledFunctions(body).has("spinForProfile"))).toBe(true);
  });

  it("gives each error of a send to onError and goes on", async () => {
    const errors: unknown[] = [];
    let sends = 0;
    const profiles = startNodeProfiles({
      windowMs: 50,
      everyMs: 60,
      env: {},
      send: async () => {
        sends += 1;
        throw new Error("down");
      },
      onError: (error) => errors.push(error),
    });
    await spinWithTurns(300);
    await profiles?.stop();

    expect(sends).toBeGreaterThanOrEqual(2);
    expect(errors).toHaveLength(sends);
  });

  it("starts nothing with no endpoint and no send, or with OTEL_PROFILES_EXPORTER=none", () => {
    expect(startNodeProfiles({ env: {} })).toBeUndefined();
    expect(startNodeProfiles({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1", OTEL_PROFILES_EXPORTER: "none" } })).toBeUndefined();
  });
});

describe("the endpoint and the headers of the profiles signal", () => {
  it("gives the path of the signal on the endpoint, and the own variable of the signal first", () => {
    expect(profilesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4328/" })).toBe("http://127.0.0.1:4328/v1development/profiles");
    expect(profilesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://a", OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT: "http://b/p" })).toBe("http://b/p");
    expect(profilesEndpoint({})).toBeUndefined();
  });

  it("reads the pairs of the headers variable, URL-decoded", () => {
    expect(profilesHeaders({ OTEL_EXPORTER_OTLP_HEADERS: "x-a=1, x-b=two%20words,bad,=x" })).toEqual({ "x-a": "1", "x-b": "two words" });
    expect(profilesHeaders({ OTEL_EXPORTER_OTLP_HEADERS: "x-a=1", OTEL_EXPORTER_OTLP_PROFILES_HEADERS: "x-p=2" })).toEqual({ "x-p": "2" });
  });
});

describe("postProfiles", () => {
  const body: ProfilesExport = { resourceProfiles: [], dictionary: { stringTable: [""] } };

  it("posts the JSON with its content type and the headers", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    await postProfiles(body, "http://sink/v1development/profiles", { authorization: "Bearer t" }, fake);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://sink/v1development/profiles");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toEqual({ authorization: "Bearer t", "content-type": "application/json" });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(body);
  });

  it("gives an error for a reply that is not 2xx", async () => {
    const fake = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;

    await expect(postProfiles(body, "http://sink/p", {}, fake)).rejects.toThrow("replied 503");
  });
});
