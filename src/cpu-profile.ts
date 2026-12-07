/**
 * The converter from a CPU profile of V8 to the JSON of OTLP profiles (opentelemetry-proto 1.12.0, `v1development`).
 *
 * The Profiler of the inspector protocol gives a CPU profile: a tree of call frames and a list of samples.
 * Each sample is the id of a node of the tree. The path from the node to the root is the stack of the sample.
 * The converter gives one stack for each node, the leaf frame first, as OTLP has it. It gives one OTLP sample for
 * each stack, with one time and one value for each V8 sample of that stack.
 *
 * - The value of each sample is the sampling interval in nanoseconds, so the sum of the values of a stack is its CPU
 *   time. The type of the values and of the period is (`cpu`, `nanoseconds`).
 * - A sample of `(idle)` is time off the CPU, so it is not in the profile. The frame `(root)` is the top of each path,
 *   so it is not in a stack. The frames `(program)` and `(garbage collector)` are CPU time, so they stay.
 * - Each table of the dictionary has the zero value at index 0, and the string table has the empty string there.
 * - The converter links no sample to a span. A reader links the samples of a profile to the spans of its service by
 *   the time of each sample.
 *
 * The module has no import: the entry `/node/profile` gives it the profile, and a test gives it a fixed profile.
 */
import type { KeyValue, OtlpProfileFunction, OtlpProfileLocation, OtlpProfileSample, OtlpProfileStack, OtlpScope, ProfilesExport } from "./otlp-json.js";

/** A call frame of a node of a CPU profile of V8. The line and the column count from 0. */
export interface CpuProfileCallFrame {
  readonly functionName: string;
  readonly scriptId?: string;
  readonly url: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
}

/** A node of a CPU profile of V8: a call frame, and the ids of the nodes that it calls */
export interface CpuProfileNode {
  readonly id: number;
  readonly callFrame: CpuProfileCallFrame;
  readonly hitCount?: number;
  readonly children?: readonly number[];
}

/**
 * A CPU profile of V8, as `Profiler.stop` of the inspector protocol gives it. The times are in microseconds of a
 * clock of V8, not of the epoch. `samples[i]` is the id of a node, and `timeDeltas[i]` is the time from the sample
 * before it (from `startTime` for the first sample).
 */
export interface CpuProfile {
  readonly nodes: readonly CpuProfileNode[];
  readonly startTime: number;
  readonly endTime: number;
  readonly samples?: readonly number[];
  readonly timeDeltas?: readonly number[];
}

/** The options of `cpuProfileToOtlp()` */
export interface CpuProfileOptions {
  /** The time of `startTime` of the profile, in milliseconds since the epoch. A fraction of a millisecond is kept to the microsecond. */
  readonly startTimeMs: number;
  /** The sampling interval of the capture, in microseconds */
  readonly intervalUs: number;
  /** The attributes of the resource, for example `service.name` */
  readonly resource?: readonly KeyValue[];
  /** The instrumentation scope of the profile */
  readonly scope?: OtlpScope;
  /** The id of the profile: 16 bytes in base64. Default: 16 random bytes. */
  readonly profileId?: string;
}

/** The name of the frame at the top of each path of a CPU profile of V8 */
const ROOT_FRAME = "(root)";

/** The name of the frame of a sample off the CPU */
const IDLE_FRAME = "(idle)";

/** The name of a function with no name */
const ANONYMOUS = "(anonymous)";

/** 16 random bytes in base64: the default id of a profile */
function randomProfileId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/** A table that gives each new key the next index, from 1. Index 0 is the zero value of the table. */
class Interner<Value> {
  readonly values: Value[];
  readonly #indexes = new Map<string, number>();

  constructor(zero: Value) {
    this.values = [zero];
  }

  /** The index of `key`, with `make()` as its value when the key is new */
  index(key: string, make: () => Value): number {
    let index = this.#indexes.get(key);
    if (index === undefined) {
      index = this.values.length;
      this.values.push(make());
      this.#indexes.set(key, index);
    }
    return index;
  }
}

/**
 * The JSON of OTLP profiles for the CPU profile `profile`: one resource, one scope, one profile, and the dictionary
 * of its stacks. A profile with no sample on the CPU gives a profile with no sample.
 */
export function cpuProfileToOtlp(profile: CpuProfile, options: CpuProfileOptions): ProfilesExport {
  const strings = new Interner<string>("");
  const string = (value: string): number => (value === "" ? 0 : strings.index(value, () => value));
  const functions = new Interner<OtlpProfileFunction>({});
  const locations = new Interner<OtlpProfileLocation>({});
  const stacks = new Interner<OtlpProfileStack>({});

  const nodes = new Map<number, CpuProfileNode>();
  const parents = new Map<number, number>();
  for (const node of profile.nodes) {
    nodes.set(node.id, node);
    for (const child of node.children ?? []) parents.set(child, node.id);
  }

  /** The index of the location of the call frame `frame` */
  const location = (frame: CpuProfileCallFrame): number => {
    const name = frame.functionName === "" ? ANONYMOUS : frame.functionName;
    const line = frame.lineNumber + 1;
    const column = frame.columnNumber + 1;
    const functionIndex = functions.index(`${name}\0${frame.url}\0${line}`, () => ({
      nameStrindex: string(name),
      systemNameStrindex: string(name),
      filenameStrindex: string(frame.url),
      startLine: line,
    }));
    return locations.index(`${functionIndex}\0${column}`, () => ({ lines: [{ functionIndex, line, column }] }));
  };

  const stackOfNode = new Map<number, number>();
  /** The index of the stack of the node `id`: the leaf frame first, with no frame `(root)` */
  const stack = (id: number): number => {
    const known = stackOfNode.get(id);
    if (known !== undefined) return known;
    const locationIndices: number[] = [];
    for (let at: number | undefined = id; at !== undefined; at = parents.get(at)) {
      const node = nodes.get(at);
      if (node === undefined || node.callFrame.functionName === ROOT_FRAME) continue;
      locationIndices.push(location(node.callFrame));
    }
    const index = stacks.index(locationIndices.join(","), () => ({ locationIndices }));
    stackOfNode.set(id, index);
    return index;
  };

  const startNanos = BigInt(Math.round(options.startTimeMs * 1000)) * 1000n;
  const intervalNanos = String(Math.round(options.intervalUs * 1000));
  const samplesOfStack = new Map<number, { times: string[]; values: string[] }>();
  const ids = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  let micros = profile.startTime;
  for (let i = 0; i < ids.length; i += 1) {
    micros += deltas[i] ?? 0;
    const id = ids[i];
    const node = id === undefined ? undefined : nodes.get(id);
    if (id === undefined || node === undefined || node.callFrame.functionName === IDLE_FRAME) continue;
    const index = stack(id);
    let sample = samplesOfStack.get(index);
    if (sample === undefined) {
      sample = { times: [], values: [] };
      samplesOfStack.set(index, sample);
    }
    sample.times.push(String(startNanos + BigInt(Math.round((micros - profile.startTime) * 1000))));
    sample.values.push(intervalNanos);
  }

  const samples: OtlpProfileSample[] = [...samplesOfStack].map(([stackIndex, sample]) => ({
    stackIndex,
    values: sample.values,
    timestampsUnixNano: sample.times,
  }));
  const cpuNanoseconds = { typeStrindex: string("cpu"), unitStrindex: string("nanoseconds") };

  return {
    resourceProfiles: [
      {
        resource: { attributes: options.resource ?? [] },
        scopeProfiles: [
          {
            ...(options.scope ? { scope: options.scope } : {}),
            profiles: [
              {
                sampleType: cpuNanoseconds,
                periodType: cpuNanoseconds,
                period: intervalNanos,
                timeUnixNano: String(startNanos),
                durationNano: String(Math.max(0, Math.round((profile.endTime - profile.startTime) * 1000))),
                profileId: options.profileId ?? randomProfileId(),
                samples,
              },
            ],
          },
        ],
      },
    ],
    dictionary: {
      mappingTable: [{}],
      locationTable: locations.values,
      functionTable: functions.values,
      linkTable: [{}],
      stringTable: strings.values,
      attributeTable: [{}],
      stackTable: stacks.values,
    },
  };
}
