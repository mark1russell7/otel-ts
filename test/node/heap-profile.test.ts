import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { heapProfileToOtlp, type HeapProfile, type HeapProfileNode, type HeapProfileOptions, type V8CallFrame } from "../../src/heap-profile.js";
import type { ProfilesExport } from "../../src/otlp-json.js";

const frame = (functionName: string, lineNumber = 0, columnNumber = 0, url = "file:///app/main.js"): V8CallFrame => ({
  functionName,
  scriptId: "1",
  url,
  lineNumber,
  columnNumber,
});

/**
 * A fixed profile: (root) calls main and an anonymous function. main allocates 100 bytes and calls build; build
 * allocates 4096 bytes and calls build again (recursion), which allocates 512 bytes. A frame with no bytes (idle) has no
 * sample.
 */
const PROFILE: HeapProfile = {
  head: {
    id: 1,
    callFrame: frame("(root)", -1, -1, ""),
    selfSize: 0,
    children: [
      {
        id: 2,
        callFrame: frame("main"),
        selfSize: 100,
        children: [{ id: 3, callFrame: frame("build", 9, 4), selfSize: 4096, children: [{ id: 4, callFrame: frame("build", 9, 4), selfSize: 512, children: [] }] }],
      },
      { id: 5, callFrame: frame("", 20, 2), selfSize: 0, children: [] },
    ],
  },
  samples: [],
};

const START_MS = 1_700_000_000_000;
const START_NANOS = BigInt(START_MS) * 1_000_000n;

const OPTIONS: HeapProfileOptions = {
  startTimeMs: START_MS,
  durationMs: 10_000,
  intervalBytes: 512 * 1024,
  resource: [{ key: "service.name", value: { stringValue: "test-service" } }],
  scope: { name: "test" },
  profileId: "AAECAwQFBgcICQoLDA0ODw==",
};

/** The parts of a converted body, and the function names of each stack, the leaf first */
function read(body: ProfilesExport) {
  const dictionary = body.dictionary!;
  const profile = body.resourceProfiles![0]!.scopeProfiles![0]!.profiles![0]!;
  const strings = dictionary.stringTable!;
  const names = (stackIndex: number | undefined): string[] =>
    dictionary.stackTable![stackIndex ?? 0]!.locationIndices!.map((location) => {
      const line = dictionary.locationTable![location]!.lines![0]!;
      return strings[dictionary.functionTable![line.functionIndex!]!.nameStrindex!]!;
    });
  const valueType = (type: { typeStrindex?: number; unitStrindex?: number } | undefined): [string, string] => [strings[type?.typeStrindex ?? 0]!, strings[type?.unitStrindex ?? 0]!];
  return { dictionary, profile, strings, names, valueType };
}

describe("heapProfileToOtlp", () => {
  it("gives one sample with the bytes of each frame that allocates, with its stack from the leaf frame", () => {
    const { profile, names } = read(heapProfileToOtlp(PROFILE, OPTIONS));
    const samples = (profile.samples ?? []).map((sample) => ({ stack: names(sample.stackIndex), values: sample.values }));

    expect(samples).toEqual([
      { stack: ["main"], values: ["100"] },
      { stack: ["build", "main"], values: ["4096"] },
      { stack: ["build", "build", "main"], values: ["512"] },
    ]);
    expect((profile.samples ?? []).every((sample) => sample.timestampsUnixNano === undefined)).toBe(true);
  });

  it("gives the type alloc_space in bytes, the period in bytes, and the window of the capture", () => {
    const { profile, valueType } = read(heapProfileToOtlp(PROFILE, OPTIONS));

    expect(valueType(profile.sampleType)).toEqual(["alloc_space", "bytes"]);
    expect(valueType(profile.periodType)).toEqual(["space", "bytes"]);
    expect(profile.period).toBe(String(512 * 1024));
    expect(profile.timeUnixNano).toBe(String(START_NANOS));
    expect(profile.durationNano).toBe(String(10_000n * 1_000_000n));
    expect(profile.profileId).toBe(OPTIONS.profileId);
  });

  it("gives the type inuse_space for the kind inuse", () => {
    const { profile, valueType } = read(heapProfileToOtlp(PROFILE, { ...OPTIONS, kind: "inuse" }));

    expect(valueType(profile.sampleType)).toEqual(["inuse_space", "bytes"]);
  });

  it("keeps the resource and the scope, and the zero value at index 0 of each table", () => {
    const body = heapProfileToOtlp(PROFILE, OPTIONS);
    const { dictionary } = read(body);

    expect(body.resourceProfiles![0]!.resource).toEqual({ attributes: OPTIONS.resource });
    expect(body.resourceProfiles![0]!.scopeProfiles![0]!.scope).toEqual({ name: "test" });
    expect(dictionary.stringTable![0]).toBe("");
    for (const table of [dictionary.mappingTable, dictionary.locationTable, dictionary.functionTable, dictionary.linkTable, dictionary.attributeTable, dictionary.stackTable]) {
      expect(table![0]).toEqual({});
    }
  });

  it("keeps one function for the two frames of a recursion, and the lines and the columns from 1", () => {
    const { dictionary, strings } = read(heapProfileToOtlp(PROFILE, OPTIONS));
    const build = dictionary.functionTable!.filter((entry) => strings[entry.nameStrindex ?? 0] === "build");

    expect(build).toHaveLength(1);
    expect(build[0]!.startLine).toBe(10);
    expect(dictionary.locationTable!.some((location) => location.lines?.[0]?.line === 10 && location.lines[0].column === 5)).toBe(true);
  });

  it("gives a profile with no sample for a profile with no bytes", () => {
    const { profile } = read(heapProfileToOtlp({ head: { callFrame: frame("(root)", -1, -1, ""), selfSize: 0, children: [] } }, OPTIONS));

    expect(profile.samples).toEqual([]);
  });

  it("converts a tree deeper than the call stack of a recursive walk", () => {
    let head: HeapProfileNode = { callFrame: frame("deep"), selfSize: 1, children: [] };
    for (let depth = 0; depth < 20_000; depth += 1) head = { callFrame: frame(`f${depth % 7}`), selfSize: 0, children: [head] };
    const { profile } = read(heapProfileToOtlp({ head: { callFrame: frame("(root)", -1, -1, ""), selfSize: 0, children: [head] } }, OPTIONS));

    expect(profile.samples).toHaveLength(1);
  });
});

/** A random tree of call frames with whole numbers of bytes. The names repeat, so some stacks are equal. */
const trees = fc.letrec<{ node: HeapProfileNode }>((tie) => ({
  node: fc.record({
    callFrame: fc.record({
      functionName: fc.constantFrom("a", "b", "c", ""),
      url: fc.constantFrom("file:///x.js", "node:internal/y"),
      lineNumber: fc.nat({ max: 3 }),
      columnNumber: fc.nat({ max: 3 }),
    }),
    selfSize: fc.oneof(fc.constant(0), fc.nat({ max: 1_000_000 })),
    // The depth bias of oneof ends the recursion: the deeper a node, the more often it has no children.
    children: fc.oneof({ depthSize: "small", depthIdentifier: "heap" }, fc.constant([]), fc.array(tie("node"), { maxLength: 3, depthIdentifier: "heap" })),
  }),
})).node;

/** The nodes of a tree, each with its depth from the root of the profile (the root has depth 0) */
function nodesOf(head: HeapProfileNode): { node: HeapProfileNode; depth: number }[] {
  const all: { node: HeapProfileNode; depth: number }[] = [];
  const pending = [{ node: head, depth: 0 }];
  for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
    all.push(entry);
    for (const child of entry.node.children ?? []) pending.push({ node: child, depth: entry.depth + 1 });
  }
  return all;
}

describe("heapProfileToOtlp (property)", () => {
  it("keeps the sum of the bytes, gives each stack one sample, and gives the leaf frame of each node first", () => {
    fc.assert(
      fc.property(fc.array(trees, { maxLength: 4 }), (children) => {
        const head: HeapProfileNode = { callFrame: frame("(root)", -1, -1, ""), selfSize: 0, children };
        const { profile, names, dictionary } = read(heapProfileToOtlp({ head }, OPTIONS));
        const samples = profile.samples ?? [];
        const nodes = nodesOf(head).filter((entry) => entry.depth > 0);
        const bytes = nodes.reduce((sum, entry) => sum + entry.node.selfSize, 0);
        const sampled = samples.reduce((sum, sample) => sum + Number(sample.values?.[0]), 0);
        const stacks = samples.map((sample) => sample.stackIndex);
        const leaves = new Set(nodes.filter((entry) => entry.node.selfSize > 0).map((entry) => entry.node.callFrame.functionName || "(anonymous)"));

        expect(sampled).toBe(bytes);
        expect(new Set(stacks).size).toBe(stacks.length);
        expect(stacks.every((index) => index !== undefined && index > 0 && index < dictionary.stackTable!.length)).toBe(true);
        expect(samples.every((sample) => Number(sample.values?.[0]) > 0)).toBe(true);
        expect(new Set(samples.map((sample) => names(sample.stackIndex)[0]))).toEqual(leaves);
        expect(samples.every((sample) => !names(sample.stackIndex).includes("(root)"))).toBe(true);
      }),
      { seed: seedOf("otel-ts heapProfileToOtlp: the bytes and the stacks of each tree"), numRuns: 200 },
    );
  });
});
