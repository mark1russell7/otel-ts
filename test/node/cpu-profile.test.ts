import { describe, expect, it, vi } from "vitest";
import { cpuProfileToOtlp, type CpuProfile, type CpuProfileCallFrame } from "../../src/cpu-profile.js";

const frame = (functionName: string, lineNumber = 0, columnNumber = 0, url = "file:///app/main.js"): CpuProfileCallFrame => ({
  functionName,
  scriptId: "1",
  url,
  lineNumber,
  columnNumber,
});

/**
 * A fixed profile: (root) calls main and (idle); main calls hot; hot calls hot again (recursion) and an anonymous
 * function. The samples hit hot, hot, (idle), main, the recursive hot, and the anonymous function.
 */
const PROFILE: CpuProfile = {
  nodes: [
    { id: 1, callFrame: frame("(root)", -1, -1, ""), children: [2, 5] },
    { id: 2, callFrame: frame("main"), children: [3] },
    { id: 3, callFrame: frame("hot", 9, 4), children: [4, 6] },
    { id: 4, callFrame: frame("hot", 9, 4) },
    { id: 5, callFrame: frame("(idle)", -1, -1, "") },
    { id: 6, callFrame: frame("", 20, 2) },
  ],
  startTime: 1000,
  endTime: 7000,
  samples: [3, 3, 5, 2, 4, 6],
  timeDeltas: [100, 1000, 1000, 1000, 1000, 1000],
};

const START_MS = 1_700_000_000_000;
const START_NANOS = BigInt(START_MS) * 1_000_000n;

function convert() {
  const body = cpuProfileToOtlp(PROFILE, {
    startTimeMs: START_MS,
    intervalUs: 1000,
    resource: [{ key: "service.name", value: { stringValue: "test-service" } }],
    scope: { name: "test" },
    profileId: "AAECAwQFBgcICQoLDA0ODw==",
  });
  const dictionary = body.dictionary!;
  const profile = body.resourceProfiles![0]!.scopeProfiles![0]!.profiles![0]!;
  const strings = dictionary.stringTable!;
  /** The names of the functions of a stack, the leaf first */
  const names = (stackIndex: number | undefined): string[] =>
    dictionary.stackTable![stackIndex ?? 0]!.locationIndices!.map((location) => {
      const line = dictionary.locationTable![location]!.lines![0]!;
      return strings[dictionary.functionTable![line.functionIndex!]!.nameStrindex!]!;
    });
  return { body, dictionary, profile, strings, names };
}

describe("cpuProfileToOtlp", () => {
  it("puts the zero value at index 0 of each table of the dictionary", () => {
    const { dictionary } = convert();

    expect(dictionary.stringTable![0]).toBe("");
    for (const table of [dictionary.mappingTable, dictionary.locationTable, dictionary.functionTable, dictionary.linkTable, dictionary.attributeTable, dictionary.stackTable]) {
      expect(table![0]).toEqual({});
    }
  });

  it("gives each stack the leaf frame first, with no frame (root)", () => {
    const { profile, names } = convert();
    const stacks = profile.samples!.map((sample) => names(sample.stackIndex));

    expect(stacks).toEqual([["hot", "main"], ["main"], ["hot", "hot", "main"], ["(anonymous)", "hot", "main"]]);
  });

  it("leaves out the samples of (idle) and keeps one time and one value for each other sample", () => {
    const { profile } = convert();
    const [hot, main, recursive, anonymous] = profile.samples!;
    const at = (offsetMicros: number): string => String(START_NANOS + BigInt(offsetMicros) * 1000n);

    expect(hot!.timestampsUnixNano).toEqual([at(100), at(1100)]);
    expect(main!.timestampsUnixNano).toEqual([at(3100)]);
    expect(recursive!.timestampsUnixNano).toEqual([at(4100)]);
    expect(anonymous!.timestampsUnixNano).toEqual([at(5100)]);
    expect(profile.samples!.flatMap((sample) => sample.values)).toEqual(Array(5).fill("1000000"));
  });

  it("gives one function for the frames of one function, and its first line and column from 1", () => {
    const { dictionary, strings } = convert();
    const hot = dictionary.functionTable!.filter((entry) => strings[entry.nameStrindex ?? 0] === "hot");

    expect(hot).toEqual([{ nameStrindex: hot[0]!.nameStrindex, systemNameStrindex: hot[0]!.nameStrindex, filenameStrindex: strings.indexOf("file:///app/main.js"), startLine: 10 }]);
    expect(dictionary.locationTable!.slice(1).map((location) => location.lines![0]!.column)).toContain(5);
  });

  it("gives the type (cpu, nanoseconds), the period, the times, the id and the resource of the profile", () => {
    const { body, profile, strings } = convert();

    expect(strings[profile.sampleType!.typeStrindex!]).toBe("cpu");
    expect(strings[profile.sampleType!.unitStrindex!]).toBe("nanoseconds");
    expect(profile.periodType).toEqual(profile.sampleType);
    expect(profile.period).toBe("1000000");
    expect(profile.timeUnixNano).toBe(String(START_NANOS));
    expect(profile.durationNano).toBe("6000000");
    expect(profile.profileId).toBe("AAECAwQFBgcICQoLDA0ODw==");
    expect(body.resourceProfiles![0]!.resource!.attributes).toEqual([{ key: "service.name", value: { stringValue: "test-service" } }]);
    expect(body.resourceProfiles![0]!.scopeProfiles![0]!.scope).toEqual({ name: "test" });
  });

  it("gives JSON that a round trip keeps, and a random id of 16 bytes by default", () => {
    const body = cpuProfileToOtlp(PROFILE, { startTimeMs: START_MS, intervalUs: 1000 });
    const id = body.resourceProfiles![0]!.scopeProfiles![0]!.profiles![0]!.profileId!;

    expect(JSON.parse(JSON.stringify(body))).toEqual(body);
    expect(atob(id)).toHaveLength(16);
  });

  it("makes the random id with no Web Crypto, because its first use costs each process more than 1 ms of CPU time", () => {
    const read = vi.fn();
    vi.stubGlobal("crypto", new Proxy({}, { get: (_, name) => read(name) }));
    try {
      const ids = Array.from({ length: 100 }, () => cpuProfileToOtlp(PROFILE, { startTimeMs: START_MS, intervalUs: 1000 }).resourceProfiles![0]!.scopeProfiles![0]!.profiles![0]!.profileId!);
      expect(new Set(ids).size).toBe(100);
      for (const id of ids) expect(atob(id)).toHaveLength(16);
      expect(read).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("gives a profile with no sample for a profile with only idle time", () => {
    const body = cpuProfileToOtlp({ ...PROFILE, samples: [5, 5], timeDeltas: [10, 10] }, { startTimeMs: START_MS, intervalUs: 1000 });

    expect(body.resourceProfiles![0]!.scopeProfiles![0]!.profiles![0]!.samples).toEqual([]);
    expect(body.dictionary!.stackTable).toEqual([{}]);
  });
});
