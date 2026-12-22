import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import type { ProfilesExport } from "../../src/otlp-json.js";
import {
  captureCpuProfile,
  captureHeapProfile,
  cpuProfileToOtlp,
  heapProfileToOtlp,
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

/** The functions of the samples of `body`, each with the name of its file */
function sampledFrames(body: ProfilesExport): { name: string; file: string }[] {
  const dictionary = body.dictionary ?? {};
  const strings = dictionary.stringTable ?? [];
  const frames = new Map<string, { name: string; file: string }>();
  for (const sample of body.resourceProfiles?.[0]?.scopeProfiles?.[0]?.profiles?.[0]?.samples ?? []) {
    for (const location of dictionary.stackTable?.[sample.stackIndex ?? 0]?.locationIndices ?? []) {
      for (const line of dictionary.locationTable?.[location]?.lines ?? []) {
        const entry = dictionary.functionTable?.[line.functionIndex ?? 0];
        const frame = { name: strings[entry?.nameStrindex ?? 0] ?? "", file: strings[entry?.filenameStrindex ?? 0] ?? "" };
        frames.set(`${frame.name}\0${frame.file}`, frame);
      }
    }
  }
  return [...frames.values()];
}

/** The names of the functions of the samples of `body` */
function sampledFunctions(body: ProfilesExport): Set<string> {
  return new Set(sampledFrames(body).map((frame) => frame.name));
}

/** Objects that an allocation keeps alive, so the inuse kind of a heap capture has bytes */
const kept: unknown[] = [];

/** A function that allocates with a name that the samples of a heap profile must show */
function allocateForProfile(count: number, keep: boolean): void {
  for (let i = 0; i < count; i += 1) {
    const object = { index: i, text: `item ${i}`, list: [i, i + 1, i + 2] };
    if (keep) kept.push(object);
  }
}

/** Allocate in steps for `ms` ms, with a turn of the event loop between the steps, so the timers of a capture fire */
async function allocateWithTurns(ms: number, keep = false): Promise<void> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    allocateForProfile(5_000, keep);
    await nextTurn();
  }
}

/** The type and the unit of the values of the first profile of `body` */
function sampleTypeOf(body: ProfilesExport): [string, string] {
  const strings = body.dictionary?.stringTable ?? [];
  const type = body.resourceProfiles?.[0]?.scopeProfiles?.[0]?.profiles?.[0]?.sampleType;
  return [strings[type?.typeStrindex ?? 0] ?? "", strings[type?.unitStrindex ?? 0] ?? ""];
}

/** The sum of the values of the samples of the first profile of `body` */
function valueSum(body: ProfilesExport): number {
  const samples = body.resourceProfiles?.[0]?.scopeProfiles?.[0]?.profiles?.[0]?.samples ?? [];
  return samples.reduce((sum, sample) => sum + (sample.values ?? []).reduce<number>((all, value) => all + Number(value), 0), 0);
}

/** The file of this test, as the frames of the samples name it */
const THIS_FILE = "node-profile.test.ts";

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

describe("captureHeapProfile", () => {
  it("captures the allocations of a function, also the objects that the garbage collector frees", async () => {
    const capturing = captureHeapProfile({ durationMs: 300, intervalBytes: 4096 });
    await allocateWithTurns(400);
    const capture = await capturing;
    const body = heapProfileToOtlp(capture.profile, capture);
    const names = [...sampledFunctions(body)].join(", ");

    expect(sampledFunctions(body).has("allocateForProfile"), `the samples hold no allocateForProfile: ${names}`).toBe(true);
    expect(sampleTypeOf(body)).toEqual(["alloc_space", "bytes"]);
    expect(valueSum(body)).toBeGreaterThan(0);
    expect(capture.intervalBytes).toBe(4096);
    expect(capture.durationMs).toBeGreaterThanOrEqual(250);
    expect(Math.abs(capture.startTimeMs - Date.now())).toBeLessThan(10_000);
  });

  it("gives the bytes that are alive at the end for the kind inuse", async () => {
    const capturing = captureHeapProfile({ durationMs: 300, intervalBytes: 4096, kind: "inuse" });
    await allocateWithTurns(400, true);
    const capture = await capturing;
    kept.length = 0;
    const body = heapProfileToOtlp(capture.profile, capture);

    expect(sampleTypeOf(body)).toEqual(["inuse_space", "bytes"]);
    expect(sampledFunctions(body).has("allocateForProfile")).toBe(true);
  });

  it("ends early at an abort of its signal", async () => {
    const abort = new AbortController();
    const started = performance.now();
    const capturing = captureHeapProfile({ durationMs: 60_000, signal: abort.signal });
    setTimeout(() => abort.abort(), 50);
    const capture = await capturing;

    expect(performance.now() - started).toBeLessThan(5_000);
    expect(capture.profile.head.callFrame.functionName).toBe("(root)");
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
    // The check is for a function of this file, not for the name spinForProfile. On Node 24, a sample of the hot
    // spinForProfile can have the name of spinWithTurns, because V8 can inline the first function into the second.
    // The message gives the names of the samples, so a failure shows what the profile held.
    const frames = bodies.flatMap((body) => sampledFrames(body));
    const names = [...new Set(frames.map((frame) => frame.name))].join(", ");
    expect(frames.some((frame) => frame.file.includes(THIS_FILE)), `the samples hold no function of this file: ${names}`).toBe(true);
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

  it("sends a heap profile of each window next to the CPU profile with the option heap", async () => {
    const bodies: ProfilesExport[] = [];
    const profiles = startNodeProfiles({
      serviceName: "test-service",
      windowMs: 250,
      everyMs: 300,
      intervalUs: 1000,
      heap: { intervalBytes: 4096 },
      env: {},
      send: async (body) => {
        bodies.push(body);
      },
    });
    await allocateWithTurns(700);
    await profiles?.stop();
    const heap = bodies.filter((body) => sampleTypeOf(body)[0] === "alloc_space");
    const cpu = bodies.filter((body) => sampleTypeOf(body)[0] === "cpu");

    expect(heap.length).toBeGreaterThanOrEqual(2);
    expect(cpu).toHaveLength(heap.length);
    expect(heap.some((body) => sampledFunctions(body).has("allocateForProfile"))).toBe(true);
    expect(heap[0]?.resourceProfiles?.[0]?.resource?.attributes).toContainEqual({ key: "service.name", value: { stringValue: "test-service" } });
  });

  it("sends only heap profiles with cpu false, and gives an error of one kind to onError with no stop of the other", async () => {
    const types: string[] = [];
    const profiles = startNodeProfiles({
      windowMs: 100,
      everyMs: 120,
      cpu: false,
      heap: true,
      env: {},
      send: async (body) => {
        types.push(sampleTypeOf(body)[0]);
      },
    });
    await allocateWithTurns(300);
    await profiles?.stop();

    expect(types.length).toBeGreaterThanOrEqual(2);
    expect(new Set(types)).toEqual(new Set(["alloc_space"]));

    const errors: unknown[] = [];
    const sent: string[] = [];
    const mixed = startNodeProfiles({
      windowMs: 100,
      everyMs: 120,
      heap: true,
      env: {},
      send: async (body) => {
        const [type] = sampleTypeOf(body);
        if (type === "cpu") throw new Error("down");
        sent.push(type);
      },
      onError: (error) => errors.push(error),
    });
    await allocateWithTurns(300);
    await mixed?.stop();

    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(errors).toHaveLength(sent.length);
  });

  it("starts nothing with no endpoint and no send, with OTEL_PROFILES_EXPORTER=none, or with no kind of profile", () => {
    expect(startNodeProfiles({ env: {}, send: async () => {}, cpu: false })).toBeUndefined();
    expect(startNodeProfiles({ env: {}, send: async () => {}, cpu: false, heap: false })).toBeUndefined();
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
