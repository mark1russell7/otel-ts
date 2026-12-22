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
 * - Each table of the dictionary has the zero value at index 0, and the string table has the empty string there. The
 *   dictionary builder of `profile-dictionary.ts` makes the tables.
 * - With the option `spans`, a sample has the link of the span that was active at its time, and one stack gives one
 *   OTLP sample for each span. A sample with no active span has no link. Without the option, no sample has a link, and a
 *   reader links the samples to the spans of the service by the time of each sample.
 *
 * The module imports only the dictionary builder: the entry `/node/profile` gives it the profile, and a test gives it a fixed profile.
 */
import type { KeyValue, OtlpProfileSample, OtlpScope, ProfilesExport } from "./otlp-json.js";
import { ProfileDictionary, randomProfileId, ROOT_FRAME } from "./profile-dictionary.js";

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

/** The span of a sample: the ids in hex */
export interface ProfileSpanLink {
  readonly traceId: string;
  readonly spanId: string;
}

/**
 * The active span over the time of a capture. `links[i]` is the active span from `startsUs[i]` to the next start. It is
 * `undefined` when no span is active. The starts are in microseconds from the start of the profile, in order.
 */
export interface SpanTimeline {
  readonly startsUs: readonly number[];
  readonly links: readonly (ProfileSpanLink | undefined)[];
}

/** This function finds the span of a time in a timeline. `atUs` is the time from the start of the profile, in microseconds. */
export const spanAt = (timeline: SpanTimeline, atUs: number): ProfileSpanLink | undefined => {
  let low = 0;
  let high = timeline.startsUs.length;
  // The first start after the time. The entry before it holds the time.
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((timeline.startsUs[middle] ?? Number.POSITIVE_INFINITY) <= atUs) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? undefined : timeline.links[low - 1];
};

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
  /** The active span over the time of the capture. With it, each sample in a span has a link to the span. */
  readonly spans?: SpanTimeline;
}

/** The name of the frame of a sample off the CPU */
const IDLE_FRAME = "(idle)";

/**
 * The JSON of OTLP profiles for the CPU profile `profile`: one resource, one scope, one profile, and the dictionary
 * of its stacks. A profile with no sample on the CPU gives a profile with no sample.
 */
export function cpuProfileToOtlp(profile: CpuProfile, options: CpuProfileOptions): ProfilesExport {
  const dictionary = new ProfileDictionary();

  const nodes = new Map<number, CpuProfileNode>();
  const parents = new Map<number, number>();
  for (const node of profile.nodes) {
    nodes.set(node.id, node);
    for (const child of node.children ?? []) parents.set(child, node.id);
  }

  const stackOfNode = new Map<number, number>();
  /** The index of the stack of the node `id`: the leaf frame first, with no frame `(root)` */
  const stack = (id: number): number => {
    const known = stackOfNode.get(id);
    if (known !== undefined) return known;
    const locationIndices: number[] = [];
    for (let at: number | undefined = id; at !== undefined; at = parents.get(at)) {
      const node = nodes.get(at);
      if (node === undefined || node.callFrame.functionName === ROOT_FRAME) continue;
      locationIndices.push(dictionary.location(node.callFrame));
    }
    const index = dictionary.stack(locationIndices);
    stackOfNode.set(id, index);
    return index;
  };

  const startNanos = BigInt(Math.round(options.startTimeMs * 1000)) * 1000n;
  const intervalNanos = String(Math.round(options.intervalUs * 1000));
  const samplesOfStack = new Map<string, { stackIndex: number; linkIndex: number; times: string[]; values: string[] }>();
  const ids = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  let micros = profile.startTime;
  for (let i = 0; i < ids.length; i += 1) {
    micros += deltas[i] ?? 0;
    const id = ids[i];
    const node = id === undefined ? undefined : nodes.get(id);
    if (id === undefined || node === undefined || node.callFrame.functionName === IDLE_FRAME) continue;
    const stackIndex = stack(id);
    const linkIndex = options.spans === undefined ? 0 : dictionary.link(spanAt(options.spans, micros - profile.startTime));
    const key = `${stackIndex}\0${linkIndex}`;
    let sample = samplesOfStack.get(key);
    if (sample === undefined) {
      sample = { stackIndex, linkIndex, times: [], values: [] };
      samplesOfStack.set(key, sample);
    }
    sample.times.push(String(startNanos + BigInt(Math.round((micros - profile.startTime) * 1000))));
    sample.values.push(intervalNanos);
  }

  const samples: OtlpProfileSample[] = [...samplesOfStack.values()].map((sample) => ({
    stackIndex: sample.stackIndex,
    ...(sample.linkIndex === 0 ? {} : { linkIndex: sample.linkIndex }),
    values: sample.values,
    timestampsUnixNano: sample.times,
  }));
  const cpuNanoseconds = dictionary.valueType("cpu", "nanoseconds");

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
    dictionary: dictionary.tables(),
  };
}
