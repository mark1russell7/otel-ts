/**
 * The entry `@mark1russell7/otel-ts/node/profile`: CPU and heap profiles of a Node program, sent as OTLP profiles.
 *
 * The collector uses the Profiler and the HeapProfiler of `node:inspector` in the process: no native package and no
 * second process. By default it captures 10 s in each minute, with a CPU sample each 10 ms. With the option `heap`, it
 * also samples the allocations of the same window, one sample for each 512 KiB. It sends each capture as the JSON of
 * OTLP profiles (opentelemetry-proto 1.12.0) to `/v1development/profiles` of `OTEL_EXPORTER_OTLP_ENDPOINT`.
 *
 * ```ts no-run
 * import { startNodeProfiles } from "@mark1russell7/otel-ts/node/profile";
 *
 * const profiles = startNodeProfiles({ serviceName: "my-service", heap: true });
 * // The work of the program, then:
 * await profiles?.stop();
 * ```
 *
 * The OpenTelemetry profiles signal is in development. A later version of the format can change, so the converter
 * of each kind of profile is one module (`cpu-profile.ts`, `heap-profile.ts`). With the option `spans`, each CPU
 * sample has the id of the span that it ran in. Without it, a reader links the samples to the spans of the service by
 * the time of each sample. A heap profile has no times, so a reader links it by its window.
 *
 * The entry loads `@opentelemetry/api` and the modules of Node only.
 *
 * @packageDocumentation
 */
import { Session } from "node:inspector/promises";
import { diag } from "@opentelemetry/api";
import { cpuProfileToOtlp, type CpuProfile, type SpanTimeline } from "./cpu-profile.js";
import { heapProfileToOtlp, type HeapProfile, type HeapProfileKind } from "./heap-profile.js";
import type { KeyValue, ProfilesExport } from "./otlp-json.js";
import { recordActiveSpans, type SpanRecord } from "./profile-spans.js";

export { cpuProfileToOtlp } from "./cpu-profile.js";
export type { CpuProfile, CpuProfileCallFrame, CpuProfileNode, CpuProfileOptions, ProfileSpanLink, SpanTimeline } from "./cpu-profile.js";
export { HEAP_SAMPLE_TYPES, HEAP_SAMPLE_UNIT, heapProfileToOtlp } from "./heap-profile.js";
export type { HeapProfile, HeapProfileKind, HeapProfileNode, HeapProfileOptions, HeapProfileSample, V8CallFrame } from "./heap-profile.js";

/** The default length of a capture: 10 s */
export const DEFAULT_PROFILE_WINDOW_MS = 10_000;

/** The default time from the start of a capture to the start of the next one: 60 s */
export const DEFAULT_PROFILE_EVERY_MS = 60_000;

/** The default sampling interval: 10 ms, in microseconds */
export const DEFAULT_PROFILE_INTERVAL_US = 10_000;

/** The default sampling interval of a heap profile: one sample for each 512 KiB of allocations, in bytes */
export const DEFAULT_HEAP_INTERVAL_BYTES = 524_288;

/** The path of the profiles signal of OTLP/HTTP, while the signal is in development */
export const PROFILES_PATH = "/v1development/profiles";

/** The options of `captureCpuProfile()` */
export interface CpuCaptureOptions {
  /** The length of the capture, in milliseconds */
  durationMs: number;
  /** The sampling interval, in microseconds. Default: `DEFAULT_PROFILE_INTERVAL_US`. */
  intervalUs?: number;
  /** A signal that ends the capture early. The capture then gives the samples up to the abort. */
  signal?: AbortSignal;
  /**
   * Let the process exit during the capture. Default: false, so a caller that awaits the capture keeps the process
   * alive. The loop of `startNodeProfiles()` sets it.
   */
  unref?: boolean;
  /**
   * Record the active span during the capture, so `cpuProfileToOtlp()` can give each sample the id of its span. The
   * record costs time for each callback and each continuation of a promise during the capture. Default: false.
   */
  spans?: boolean;
}

/** A CPU profile of V8 and the facts that the converter needs */
export interface CpuCapture {
  readonly profile: CpuProfile;
  /** The time of the start of the capture, in milliseconds since the epoch */
  readonly startTimeMs: number;
  /** The sampling interval of the capture, in microseconds */
  readonly intervalUs: number;
  /** The active span over the time of the capture, with the option `spans` */
  readonly spans?: SpanTimeline;
}

/** A wait of `ms` milliseconds that ends early at an abort of `signal` */
function wait(ms: number, signal: AbortSignal | undefined, unref: boolean): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    if (unref) timer.unref();
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Capture a CPU profile of this process for `durationMs` ms with the Profiler of `node:inspector`. Each capture has
 * its own inspector session, and the session ends after the capture, also after an error.
 */
export async function captureCpuProfile(options: CpuCaptureOptions): Promise<CpuCapture> {
  const intervalUs = options.intervalUs ?? DEFAULT_PROFILE_INTERVAL_US;
  const session = new Session();
  session.connect();
  let record: SpanRecord | undefined;
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: intervalUs });
    const startTimeMs = performance.timeOrigin + performance.now();
    record = options.spans === true ? recordActiveSpans() : undefined;
    await session.post("Profiler.start");
    await wait(options.durationMs, options.signal, options.unref ?? false);
    const { profile } = await session.post("Profiler.stop");
    const spans = record?.stop(profile.startTime);
    record = undefined;
    return { profile: profile as CpuProfile, startTimeMs, intervalUs, ...(spans === undefined ? {} : { spans }) };
  } finally {
    // After an error, the hook of the record stops too.
    record?.stop(0);
    session.disconnect();
  }
}

/** The options of `captureHeapProfile()` */
export interface HeapCaptureOptions {
  /** The length of the capture, in milliseconds */
  durationMs: number;
  /** The sampling interval, in bytes. Default: `DEFAULT_HEAP_INTERVAL_BYTES`. */
  intervalBytes?: number;
  /**
   * The kind of the bytes. `alloc` keeps the objects that the garbage collector frees during the capture, so the profile
   * has all the allocations of the window. `inuse` keeps only the objects that are alive at the end. Default: `alloc`.
   */
  kind?: HeapProfileKind;
  /** A signal that ends the capture early. The capture then gives the samples up to the abort. */
  signal?: AbortSignal;
  /** Let the process exit during the capture. Default: false. The loop of `startNodeProfiles()` sets it. */
  unref?: boolean;
}

/** A sampling heap profile of V8 and the facts that the converter needs */
export interface HeapCapture {
  readonly profile: HeapProfile;
  /** The time of the start of the capture, in milliseconds since the epoch */
  readonly startTimeMs: number;
  /** The length of the capture, in milliseconds */
  readonly durationMs: number;
  /** The sampling interval of the capture, in bytes */
  readonly intervalBytes: number;
  readonly kind: HeapProfileKind;
}

/**
 * Capture a sampling heap profile of this process for `durationMs` ms with the HeapProfiler of `node:inspector`. Each
 * capture has its own inspector session, and the session ends after the capture, also after an error.
 */
export async function captureHeapProfile(options: HeapCaptureOptions): Promise<HeapCapture> {
  const intervalBytes = options.intervalBytes ?? DEFAULT_HEAP_INTERVAL_BYTES;
  const kind = options.kind ?? "alloc";
  const collected = kind === "alloc";
  const session = new Session();
  session.connect();
  try {
    await session.post("HeapProfiler.enable");
    const startTimeMs = performance.timeOrigin + performance.now();
    await session.post("HeapProfiler.startSampling", {
      samplingInterval: intervalBytes,
      includeObjectsCollectedByMajorGC: collected,
      includeObjectsCollectedByMinorGC: collected,
    });
    await wait(options.durationMs, options.signal, options.unref ?? false);
    const { profile } = await session.post("HeapProfiler.stopSampling");
    const durationMs = performance.timeOrigin + performance.now() - startTimeMs;
    return { profile: profile satisfies HeapProfile, startTimeMs, durationMs, intervalBytes, kind };
  } finally {
    session.disconnect();
  }
}

/** The URL of the profiles signal: `OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT`, else `OTEL_EXPORTER_OTLP_ENDPOINT` and the path of the signal */
export function profilesEndpoint(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const own = env["OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT"];
  if (own) return own;
  const base = env["OTEL_EXPORTER_OTLP_ENDPOINT"];
  if (!base) return undefined;
  return base.endsWith("/") ? `${base}${PROFILES_PATH.slice(1)}` : `${base}${PROFILES_PATH}`;
}

/**
 * The headers of `OTEL_EXPORTER_OTLP_PROFILES_HEADERS`, else of `OTEL_EXPORTER_OTLP_HEADERS`: pairs `key=value`
 * separated by commas, each part URL-encoded, as the specification of the variables gives them.
 */
export function profilesHeaders(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const text = env["OTEL_EXPORTER_OTLP_PROFILES_HEADERS"] ?? env["OTEL_EXPORTER_OTLP_HEADERS"] ?? "";
  const headers: Record<string, string> = {};
  for (const pair of text.split(",")) {
    const at = pair.indexOf("=");
    if (at <= 0) continue;
    const key = decodeURIComponent(pair.slice(0, at).trim());
    const value = decodeURIComponent(pair.slice(at + 1).trim());
    if (key !== "") headers[key] = value;
  }
  return headers;
}

/** Send `body` to `endpoint` as OTLP/HTTP JSON. A reply that is not 2xx is an error. */
export async function postProfiles(
  body: ProfilesExport,
  endpoint: string,
  headers: Record<string, string> = {},
  fetchFunction: typeof fetch = fetch,
): Promise<void> {
  const reply = await fetchFunction(endpoint, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  await reply.body?.cancel();
  if (!reply.ok) throw new Error(`the profiles endpoint ${endpoint} replied ${reply.status}`);
}

/** The options of `startNodeProfiles()` */
export interface NodeProfilesOptions {
  /** The name of the service. Default: `OTEL_SERVICE_NAME`, else `unknown_service:node`. */
  serviceName?: string;
  /** More attributes of the resource, for example `service.instance.id` */
  resource?: Readonly<Record<string, string | number | boolean>>;
  /** The length of each capture, in milliseconds. Default: `DEFAULT_PROFILE_WINDOW_MS`. */
  windowMs?: number;
  /** The time from the start of a capture to the start of the next one, in milliseconds. Default: `DEFAULT_PROFILE_EVERY_MS`. */
  everyMs?: number;
  /** The sampling interval, in microseconds. Default: `DEFAULT_PROFILE_INTERVAL_US`. */
  intervalUs?: number;
  /** Capture CPU profiles. Default: true. */
  cpu?: boolean;
  /**
   * Give each CPU sample the id of the span that it ran in. The record of the active span costs time for each callback
   * and each continuation of a promise, only during a capture. Default: false.
   */
  spans?: boolean;
  /**
   * Capture heap profiles in the same windows as the CPU profiles: `true`, or the sampling interval in bytes and the
   * kind of the bytes. Default: false.
   */
  heap?: boolean | { readonly intervalBytes?: number; readonly kind?: HeapProfileKind };
  /** The environment of the endpoint, of the headers and of the service name. Default: `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Send each body. With it, the collector sends to it, also with no endpoint. Default: `postProfiles()` to `profilesEndpoint()`. */
  send?: (body: ProfilesExport) => Promise<void>;
  /** The collector gives each error of a capture or of a send to this function. Default: a warning of the diagnostics logger of `@opentelemetry/api`. */
  onError?: (error: unknown) => void;
}

/** A running collector of CPU and heap profiles */
export interface NodeProfiles {
  /** Stop the collector. A capture in progress ends at once, and its samples are sent before the promise resolves. */
  stop(): Promise<void>;
}

/** The attributes of the resource of the profiles */
function resourceAttributes(serviceName: string, extra: Readonly<Record<string, string | number | boolean>>): KeyValue[] {
  const attributes: Record<string, string | number | boolean> = {
    "service.name": serviceName,
    "process.pid": process.pid,
    "process.runtime.name": "nodejs",
    "process.runtime.version": process.versions.node,
    ...extra,
  };
  return Object.entries(attributes).map(([key, value]) => ({
    key,
    value: typeof value === "string" ? { stringValue: value } : typeof value === "boolean" ? { boolValue: value } : Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value },
  }));
}

/**
 * Start a collector of CPU profiles, and of heap profiles with the option `heap`. It captures `windowMs` ms at the
 * start of each `everyMs` ms, and it sends each capture as OTLP profiles: one body for the CPU and one body for the
 * heap. With no endpoint and no `send`, with `OTEL_PROFILES_EXPORTER=none`, or with no kind of profile, it starts nothing
 * and gives `undefined`. The timers of the collector let the process exit.
 */
export function startNodeProfiles(options: NodeProfilesOptions = {}): NodeProfiles | undefined {
  const env = options.env ?? process.env;
  if (env["OTEL_PROFILES_EXPORTER"] === "none") return undefined;
  const endpoint = profilesEndpoint(env);
  const send = options.send ?? (endpoint === undefined ? undefined : (body: ProfilesExport) => postProfiles(body, endpoint, profilesHeaders(env)));
  if (send === undefined) return undefined;
  const cpu = options.cpu ?? true;
  const heap = options.heap === true ? {} : options.heap === false || options.heap === undefined ? undefined : options.heap;
  if (!cpu && heap === undefined) return undefined;

  const windowMs = options.windowMs ?? DEFAULT_PROFILE_WINDOW_MS;
  const everyMs = Math.max(options.everyMs ?? DEFAULT_PROFILE_EVERY_MS, windowMs);
  const intervalUs = options.intervalUs ?? DEFAULT_PROFILE_INTERVAL_US;
  const onError = options.onError ?? ((error: unknown) => diag.warn("otel-ts: a profile was not sent", error));
  const resource = resourceAttributes(options.serviceName ?? env["OTEL_SERVICE_NAME"] ?? "unknown_service:node", options.resource ?? {});
  const scope = { name: "@mark1russell7/otel-ts/node/profile" };

  const stopping = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;

  const cycle = async (): Promise<void> => {
    const started = Date.now();
    const cpuCycle = async (): Promise<void> => {
      const capture = await captureCpuProfile({ durationMs: windowMs, intervalUs, signal: stopping.signal, unref: true, spans: options.spans ?? false });
      const { profile, ...facts } = capture;
      await send(cpuProfileToOtlp(profile, { ...facts, resource, scope }));
    };
    const heapCycle = async (): Promise<void> => {
      const capture = await captureHeapProfile({ durationMs: windowMs, ...heap, signal: stopping.signal, unref: true });
      await send(heapProfileToOtlp(capture.profile, { ...capture, resource, scope }));
    };
    // The two captures share the window. An error of one capture does not stop the other.
    const cycles = [...(cpu ? [cpuCycle] : []), ...(heap === undefined ? [] : [heapCycle])];
    await Promise.all(cycles.map((each) => each().catch(onError)));
    if (stopping.signal.aborted) return;
    timer = setTimeout(run, Math.max(0, everyMs - (Date.now() - started)));
    timer.unref();
  };
  const run = (): void => {
    running = cycle();
  };
  run();

  return {
    stop: async () => {
      stopping.abort();
      clearTimeout(timer);
      await running;
    },
  };
}
