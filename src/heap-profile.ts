/**
 * The converter from a sampling heap profile of V8 to the JSON of OTLP profiles (opentelemetry-proto 1.12.0,
 * `v1development`).
 *
 * The HeapProfiler of the inspector protocol gives a sampling heap profile: a tree of call frames. Each node has the
 * bytes of the sampled allocations of its own frame (`selfSize`), as an estimate of V8 for all the allocations. The path
 * from the node to the root is the stack of the allocations.
 *
 * - The converter gives one OTLP sample for each node with bytes. Its value is the bytes of the node.
 * - The type of the values is (`alloc_space`, `bytes`) for a capture that keeps the objects that the garbage collector
 *   freed, as pprof names it: the bytes that the code allocated in the window. With no freed objects, the type is
 *   (`inuse_space`, `bytes`): the bytes that are alive at the end of the window. The type of the period is
 *   (`space`, `bytes`), and the period is the sampling interval in bytes.
 * - The frame `(root)` is the top of each path, so it is not in a stack.
 * - A sampling heap profile gives no time for each sample. Thus the samples have no times: the profile has the time and
 *   the length of the window. A reader links the profile to the spans of its service by that window.
 *
 * The module imports only the dictionary builder: the entry `/node/profile` gives it the profile, and a test gives it a
 * fixed profile.
 */
import type { KeyValue, OtlpProfileSample, OtlpScope, ProfilesExport } from "./otlp-json.js";
import { ProfileDictionary, randomProfileId, ROOT_FRAME, type V8CallFrame } from "./profile-dictionary.js";

export type { V8CallFrame } from "./profile-dictionary.js";

/** A node of a sampling heap profile of V8: a call frame, the bytes of its own allocations, and the nodes that it calls */
export interface HeapProfileNode {
  /** The id of the node. The types of `node:inspector` do not have it, but V8 gives it. */
  readonly id?: number;
  readonly callFrame: V8CallFrame;
  /** The bytes of the sampled allocations of this frame, as an estimate of V8 for all the allocations */
  readonly selfSize: number;
  readonly children?: readonly HeapProfileNode[];
}

/** A sampled allocation: its size in bytes, the id of the node that made it, and its order among the samples */
export interface HeapProfileSample {
  readonly size: number;
  readonly nodeId: number;
  readonly ordinal: number;
}

/** A sampling heap profile of V8, as `HeapProfiler.stopSampling` of the inspector protocol gives it */
export interface HeapProfile {
  readonly head: HeapProfileNode;
  readonly samples?: readonly HeapProfileSample[];
}

/** The kind of the bytes of a heap profile: all the allocations of the window, or the allocations that are alive at its end */
export type HeapProfileKind = "alloc" | "inuse";

/** The options of `heapProfileToOtlp()` */
export interface HeapProfileOptions {
  /** The time of the start of the window, in milliseconds since the epoch. A fraction of a millisecond is kept to the microsecond. */
  readonly startTimeMs: number;
  /** The length of the window, in milliseconds */
  readonly durationMs: number;
  /** The sampling interval of the capture, in bytes */
  readonly intervalBytes: number;
  /** The kind of the bytes. Default: `alloc`. */
  readonly kind?: HeapProfileKind;
  /** The attributes of the resource, for example `service.name` */
  readonly resource?: readonly KeyValue[];
  /** The instrumentation scope of the profile */
  readonly scope?: OtlpScope;
  /** The id of the profile: 16 bytes in base64. Default: 16 random bytes. */
  readonly profileId?: string;
}

/** The type of the values of a heap profile of each kind, as pprof names it */
export const HEAP_SAMPLE_TYPES: Readonly<Record<HeapProfileKind, string>> = { alloc: "alloc_space", inuse: "inuse_space" };

/** The unit of the values of a heap profile */
export const HEAP_SAMPLE_UNIT = "bytes";

/**
 * The JSON of OTLP profiles for the sampling heap profile `profile`: one resource, one scope, one profile, and the
 * dictionary of its stacks. A profile with no bytes gives a profile with no sample.
 */
export function heapProfileToOtlp(profile: HeapProfile, options: HeapProfileOptions): ProfilesExport {
  const dictionary = new ProfileDictionary();
  const bytesOfStack = new Map<number, number>();

  // A walk with an explicit list, so a deep tree cannot overflow the call stack. Each entry has the locations of the
  // path of its node, the leaf frame first.
  const pending: { node: HeapProfileNode; path: readonly number[] }[] = [{ node: profile.head, path: [] }];
  for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
    const { node } = entry;
    const path = node.callFrame.functionName === ROOT_FRAME ? entry.path : [dictionary.location(node.callFrame), ...entry.path];
    if (node.selfSize > 0 && path.length > 0) {
      const index = dictionary.stack([...path]);
      bytesOfStack.set(index, (bytesOfStack.get(index) ?? 0) + node.selfSize);
    }
    for (let i = (node.children?.length ?? 0) - 1; i >= 0; i -= 1) {
      const child = node.children?.[i];
      if (child !== undefined) pending.push({ node: child, path });
    }
  }

  const samples: OtlpProfileSample[] = [...bytesOfStack].map(([stackIndex, bytes]) => ({ stackIndex, values: [String(Math.round(bytes))] }));
  const startNanos = BigInt(Math.round(options.startTimeMs * 1000)) * 1000n;
  const kind = options.kind ?? "alloc";

  return {
    resourceProfiles: [
      {
        resource: { attributes: options.resource ?? [] },
        scopeProfiles: [
          {
            ...(options.scope ? { scope: options.scope } : {}),
            profiles: [
              {
                sampleType: dictionary.valueType(HEAP_SAMPLE_TYPES[kind], HEAP_SAMPLE_UNIT),
                periodType: dictionary.valueType("space", HEAP_SAMPLE_UNIT),
                period: String(Math.round(options.intervalBytes)),
                timeUnixNano: String(startNanos),
                durationNano: String(BigInt(Math.max(0, Math.round(options.durationMs * 1000))) * 1000n),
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
