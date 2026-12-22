import { cpuProfileToOtlp } from "@mark1russell7/otel-ts/node/profile";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { freePort, nanos, spanId, traces } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { OtlpShapeError, spanRows } from "./otlp.ts";
import { mergeRanges, overlapOf, type TimeSpan } from "./overlap.ts";
import { framePath, profileRows, WORKING_DIRECTORY, type Frame, type ProfilesExport } from "./profile-otlp.ts";
import {
  FLAME_ROOT,
  FLAME_SPAN_LOOKBACK_MS,
  flame,
  flameSpans,
  flameSpansWindowProblems,
  flameWindowProblems,
  MAX_FLAME_PROFILES,
  profiles,
  type FlameNode,
  type FlameSpansView,
} from "./profiles.ts";
import { DEFAULT_PROFILE_RULE, DEFAULT_RETENTION, HARD_LIMIT_BYTES, profileRuleOf, retentionOf, retentionProblems, type RetentionRules } from "./retention.ts";
import { openStore, type Store } from "./store.ts";

const T0 = Date.UTC(2026, 11, 7, 12);
const HOUR = 3_600_000;
const MiB = 1024 * 1024;
const MS = 1_000_000;

// One dictionary for each export. Entry 0 of each table is the zero value.
const DICTIONARY: NonNullable<ProfilesExport["dictionary"]> = {
  stringTable: [
    "",
    "cpu",
    "nanoseconds",
    "main",
    "work",
    "leaf",
    "setTimeout",
    "file:///C:/Users/user/app/src/main.ts",
    "/home/example/proj/node_modules/.pnpm/lib@1.0.0/node_modules/@scope/lib/dist/a.js",
    "/home/example/other/x.js",
    "node:internal/timers",
    "/srv/app/native.so",
  ],
  functionTable: [{}, { nameStrindex: 3, filenameStrindex: 7 }, { nameStrindex: 4, filenameStrindex: 8 }, { nameStrindex: 5, filenameStrindex: 9 }, { nameStrindex: 6, filenameStrindex: 10 }],
  mappingTable: [{}, { filenameStrindex: 11 }],
  locationTable: [
    {},
    { lines: [{ functionIndex: 1, line: 10 }] },
    { lines: [{ functionIndex: 2, line: 20 }] },
    // An inlined call: the function leaf, inlined into setTimeout
    { lines: [{ functionIndex: 3, line: 30 }, { functionIndex: 4, line: 1 }] },
    // A frame with no line: only an address in a mapping
    { mappingIndex: 1, address: 4096 },
  ],
  stackTable: [{}, { locationIndices: [2, 1] }, { locationIndices: [3, 2, 1] }, { locationIndices: [4, 1] }],
};

type Sample = NonNullable<NonNullable<NonNullable<NonNullable<ProfilesExport["resourceProfiles"]>[number]["scopeProfiles"]>[number]["profiles"]>[number]["samples"]>[number];

/** All three stacks: work 3.5 ms in 3 samples, leaf 3 ms, and the address 1 ms (1 sample with no value: 1 period) */
const allStacks = (timeMs: number): Sample[] => [
  { stackIndex: 1, values: [MS, 2 * MS], timestampsUnixNano: [nanos(timeMs + 2), nanos(timeMs + 1)] },
  { stackIndex: 2, values: [3 * MS] },
  { stackIndex: 1, values: [MS / 2] },
  { stackIndex: 3 },
];

const cpuExport = (timeMs: number, options: { readonly id?: number; readonly service?: string; readonly samples?: Sample[]; readonly links?: NonNullable<ProfilesExport["dictionary"]>["linkTable"] } = {}): ProfilesExport => ({
  resourceProfiles: [
    {
      resource: {
        attributes: [
          { key: "service.name", value: { stringValue: options.service ?? "api" } },
          { key: WORKING_DIRECTORY, value: { stringValue: "C:\\Users\\user\\app" } },
        ],
      },
      scopeProfiles: [
        {
          scope: { name: "@mark1russell7/otel-ts", version: "1.0.0" },
          profiles: [
            {
              sampleType: { typeStrindex: 1, unitStrindex: 2 },
              periodType: { typeStrindex: 1, unitStrindex: 2 },
              period: MS,
              timeUnixNano: nanos(timeMs),
              durationNano: nanos(1000),
              profileId: Buffer.from((options.id ?? 1).toString(16).padStart(32, "0"), "hex").toString("base64"),
              samples: options.samples ?? allStacks(timeMs),
            },
          ],
        },
      ],
    },
  ],
  dictionary: options.links === undefined ? DICTIONARY : { ...DICTIONARY, linkTable: options.links },
});

const withStore = <T>(rules: RetentionRules | undefined, run: (store: Store) => T): T => {
  const store = openStore(":memory:", { rules });
  try {
    return run(store);
  } finally {
    store.close();
  }
};

const count = (store: Store, table: string): number => Number(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.["n"]);

/** The tree of a flame graph as [name, self, total, children], for a short expectation */
const shape = (node: FlameNode): unknown[] => [node.name, node.self, node.total, node.children.map(shape)];

describe("the path of a frame", () => {
  it("removes the home folder in each form of path", () => {
    const cases: [string, string | undefined, string][] = [
      ["file:///C:/Users/user/app/src/a.ts", "C:\\Users\\user\\app", "src/a.ts"],
      // the drive letter and the folder names of Windows have no case
      ["file:///c:/users/user/app/src/a.ts", "C:\\Users\\user\\app\\", "src/a.ts"],
      ["C:\\Users\\user\\x\\node_modules\\pkg\\a.js", undefined, "pkg/a.js"],
      ["/home/example/a/node_modules/.pnpm/x@1/node_modules/@s/n/a.js", "/home/example/a", "@s/n/a.js"],
      ["/home/example/notes/a.js", undefined, "~/notes/a.js"],
      // a folder whose name starts with the name of the working folder is not in it
      ["/home/username/a.js", "/home/user", "~/a.js"],
      ["/root/a.js", undefined, "~/a.js"],
      ["/Users/me", undefined, "~"],
      ["file:///home/example/a%20b.js", undefined, "~/a b.js"],
      ["node:internal/timers", "/home/example", "node:internal/timers"],
      ["https://example.test/a.js", undefined, "https://example.test/a.js"],
      ["/srv/app/a.js", "/home/example", "/srv/app/a.js"],
      ["", undefined, ""],
    ];
    expect(cases.map(([url, directory]) => framePath(url, directory))).toEqual(cases.map(([, , path]) => path));
  });
});

describe("the rows of an export of profiles", () => {
  it("gives one sample row for each stack, with the frames of inlined calls, the leaf frame first", () => {
    const [row, ...others] = profileRows(cpuExport(T0));
    expect(others).toEqual([]);
    expect(row).toMatchObject({ profileId: "1".padStart(32, "0"), service: "api", timeNs: BigInt(T0) * 1_000_000n, durationNs: 1_000_000_000n, sampleType: "cpu", sampleUnit: "nanoseconds", period: MS });
    const samples = (row?.samples ?? []).map((sample) => [(JSON.parse(sample.stack.frames) as Frame[]).map((frame) => `${frame.name}@${frame.file}:${frame.line}`), sample.count, sample.total, sample.offsetsUs]);
    expect(samples).toEqual([
      [["work@@scope/lib/dist/a.js:20", "main@src/main.ts:10"], 3, 3.5 * MS, "[1000,2000]"],
      [["leaf@~/other/x.js:30", "setTimeout@node:internal/timers:1", "work@@scope/lib/dist/a.js:20", "main@src/main.ts:10"], 1, 3 * MS, null],
      [["0x1000@/srv/app/native.so:0", "main@src/main.ts:10"], 1, MS, null],
    ]);
    expect(row?.samples.every((sample) => /^[0-9a-f]{64}$/.test(sample.stack.hash))).toBe(true);
  });

  it("refuses an index past the end of its table and a number that is not whole", () => {
    expect(() => profileRows(cpuExport(T0, { samples: [{ stackIndex: 99 }] }))).toThrow(OtlpShapeError);
    expect(() => profileRows(cpuExport(T0, { samples: [{ stackIndex: 1, values: ["1.5"] }] }))).toThrow(OtlpShapeError);
    expect(() => profileRows({ ...cpuExport(T0), dictionary: { ...DICTIONARY, stackTable: [{}, { locationIndices: [9] }] } })).toThrow(OtlpShapeError);
  });

  it("gives one sample row for each stack and span, and no span for a link with no valid ids", () => {
    const links = [{}, { traceId: "A".repeat(32), spanId: "b".repeat(16) }, { traceId: "0".repeat(32), spanId: "b".repeat(16) }, { traceId: "a".repeat(32) }];
    const samples = [1, 0, 1, 2, 3].map((linkIndex): Sample => ({ stackIndex: 1, linkIndex, values: [MS] }));
    const row = profileRows(cpuExport(T0, { links, samples }))[0];

    expect(row?.samples.map((sample) => [sample.span, sample.count, sample.total])).toEqual([
      [{ traceId: "a".repeat(32), spanId: "b".repeat(16) }, 2, 2 * MS],
      [undefined, 3, 3 * MS],
    ]);
    expect(new Set(row?.samples.map((sample) => sample.stack.hash)).size).toBe(1);
    expect(() => profileRows(cpuExport(T0, { links, samples: [{ stackIndex: 1, linkIndex: 9 }] }))).toThrow(OtlpShapeError);
    expect(() => profileRows(cpuExport(T0, { links: [{}, { traceId: "no hex" }], samples: [{ stackIndex: 1, linkIndex: 1 }] }))).toThrow(OtlpShapeError);
  });

  it("gives no id for an id of zero bytes, and an empty export gives no rows", () => {
    expect(profileRows(cpuExport(T0, { id: 0 }))[0]?.profileId).toBeNull();
    expect(profileRows({})).toEqual([]);
  });
});

describe("the profiles of the store", () => {
  it("keeps each stack once, and the queries give the profiles and the flame graph of their samples", () => {
    withStore(undefined, (store) => {
      store.insert({ profiles: profileRows(cpuExport(T0 - 1000, { id: 1 })) });
      store.insert({ profiles: profileRows(cpuExport(T0, { id: 2, service: "worker" })) });
      expect([count(store, "profiles"), count(store, "samples"), count(store, "stacks")]).toEqual([2, 6, 3]);
      expect(store.db.prepare("SELECT refs FROM stacks ORDER BY id").all().map((row) => row["refs"])).toEqual([2, 2, 2]);
      // A class probe: no stored frame holds a home folder
      const frames = store.db.prepare("SELECT frames FROM stacks").all().map((row) => String(row["frames"]));
      expect(frames.filter((text) => /\/(Users|home)\/|\/root\//i.test(text))).toEqual([]);

      const list = profiles(store.db, { sinceMs: T0 - HOUR, limit: 10 });
      expect(list.map((view) => [view.profileId, view.service, view.timeMs, view.durationMs, view.stacks, view.count, view.total, view.period])).toEqual([
        ["2".padStart(32, "0"), "worker", T0, 1000, 3, 5, 7.5 * MS, MS],
        ["1".padStart(32, "0"), "api", T0 - 1000, 1000, 3, 5, 7.5 * MS, MS],
      ]);
      expect(list[0]?.resource).toMatchObject({ "service.name": "worker" });
      expect(list[0]?.scope).toMatchObject({ name: "@mark1russell7/otel-ts" });

      const one = flame(store.db, { sinceMs: T0 - HOUR, limit: 10, service: "api" });
      expect([one.sampleType, one.sampleUnit, one.profiles]).toEqual(["cpu", "nanoseconds", 1]);
      expect(shape(one.root)).toEqual([
        FLAME_ROOT,
        0,
        7.5 * MS,
        [["main", 0, 7.5 * MS, [["work", 3.5 * MS, 6.5 * MS, [["setTimeout", 0, 3 * MS, [["leaf", 3 * MS, 3 * MS, []]]]]], ["0x1000", MS, MS, []]]]],
      ]);
      expect(one.root.children[0]?.file).toBe("src/main.ts");
      const both = flame(store.db, { sinceMs: T0 - HOUR, limit: 10 });
      expect([both.profiles, both.root.total]).toEqual([2, 15 * MS]);
      const other = flame(store.db, { sinceMs: T0 - HOUR, limit: 10, type: "alloc_space", unit: "bytes" });
      expect([other.profiles, other.root.total, other.root.children]).toEqual([0, 0, []]);
      expect(flame(store.db, { sinceMs: T0 - HOUR, limit: 10, untilMs: T0 }).profiles).toBe(1);
    });
  });

  it("keeps a heap profile of the collector next to a CPU profile, and the flame graph of its type sums its bytes", () => {
    // The shape of heapProfileToOtlp() of the entry /node/profile: the type (alloc_space, bytes), the period type
    // (space, bytes), one value for each stack, and no times.
    const heapExport: ProfilesExport = {
      resourceProfiles: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
          scopeProfiles: [
            {
              scope: { name: "@mark1russell7/otel-ts/node/profile" },
              profiles: [
                {
                  sampleType: { typeStrindex: 1, unitStrindex: 2 },
                  periodType: { typeStrindex: 3, unitStrindex: 2 },
                  period: "524288",
                  timeUnixNano: nanos(T0),
                  durationNano: nanos(10_000),
                  samples: [
                    { stackIndex: 1, values: ["100"] },
                    { stackIndex: 2, values: ["4096"] },
                  ],
                },
              ],
            },
          ],
        },
      ],
      dictionary: {
        stringTable: ["", "alloc_space", "bytes", "space", "main", "build", "src/main.ts"],
        functionTable: [{}, { nameStrindex: 4, filenameStrindex: 6 }, { nameStrindex: 5, filenameStrindex: 6 }],
        locationTable: [{}, { lines: [{ functionIndex: 1, line: 1 }] }, { lines: [{ functionIndex: 2, line: 10 }] }],
        stackTable: [{}, { locationIndices: [1] }, { locationIndices: [2, 1] }],
      },
    };
    withStore(undefined, (store) => {
      store.insert({ profiles: profileRows(cpuExport(T0, { id: 1 })) });
      store.insert({ profiles: profileRows(heapExport) });

      const list = profiles(store.db, { sinceMs: T0 - HOUR, limit: 10 });
      expect(list.map((view) => [view.sampleType, view.sampleUnit, view.total]).sort()).toEqual([
        ["alloc_space", "bytes", 4196],
        ["cpu", "nanoseconds", 7.5 * MS],
      ]);
      const heap = flame(store.db, { sinceMs: T0 - HOUR, limit: 10, type: "alloc_space", unit: "bytes" });
      expect([heap.sampleType, heap.sampleUnit, heap.profiles]).toEqual(["alloc_space", "bytes", 1]);
      expect(shape(heap.root)).toEqual([FLAME_ROOT, 0, 4196, [["main", 100, 4196, [["build", 4096, 4096, []]]]]]);
      expect(flame(store.db, { sinceMs: T0 - HOUR, limit: 10 }).root.total).toBe(7.5 * MS);
    });
  });

  it("deletes the old profiles with their samples, and the prune removes the stacks that no sample uses", () => {
    const rules: RetentionRules = { ...DEFAULT_RETENTION, profiles: { maxAgeMs: HOUR, maxBytes: 16 * MiB } };
    withStore(rules, (store) => {
      store.insert({ profiles: profileRows(cpuExport(T0 - 2 * HOUR, { id: 1 })) });
      store.insert({ profiles: profileRows(cpuExport(T0, { id: 2, samples: [{ stackIndex: 1, values: [MS] }] })) });
      expect([count(store, "profiles"), count(store, "samples"), count(store, "stacks")]).toEqual([2, 4, 3]);
      const pruned = store.prune(T0, 20);
      expect([pruned.profiles, pruned.done]).toEqual([{ aged: 1, capped: 0 }, true]);
      expect([count(store, "profiles"), count(store, "samples"), count(store, "stacks")]).toEqual([1, 1, 1]);
      expect(store.sizes().profiles.rows).toBe(1);
      expect(store.deleted().profiles).toEqual({ aged: 1, capped: 0 });
    });
  });

  it("holds the size of the profiles at its cap at each insert, and deletes the oldest profiles first", () => {
    // The first profile counts its stacks. A next profile with the same stacks counts only its own rows.
    const [one, two] = withStore(undefined, (store) => {
      store.insert({ profiles: profileRows(cpuExport(T0)) });
      const first = store.sizes().profiles.bytes;
      store.insert({ profiles: profileRows(cpuExport(T0 + 1000, { id: 2 })) });
      return [first, store.sizes().profiles.bytes];
    });
    expect(two - one).toBeGreaterThan(0);
    expect(two - one).toBeLessThan(one);
    const maxBytes = Math.floor(one + 2.5 * (two - one));
    withStore({ ...DEFAULT_RETENTION, profiles: { maxAgeMs: HOUR, maxBytes } }, (store) => {
      for (let i = 0; i < 10; i++) {
        store.insert({ profiles: profileRows(cpuExport(T0 + i * 1000, { id: i + 1 })) });
        expect(store.sizes().profiles.bytes).toBeLessThanOrEqual(maxBytes);
      }
      expect(profiles(store.db, { sinceMs: 0, limit: 10 }).map((view) => view.timeMs)).toEqual([T0 + 9000, T0 + 8000, T0 + 7000]);
      expect(count(store, "samples")).toBe(9);
      expect(store.deleted().profiles).toEqual({ aged: 0, capped: 7 });
    });
  });

  it("keeps no profile when the other rules leave no space under the hard limit", () => {
    const full: RetentionRules = { ...DEFAULT_RETENTION, spans: { maxAgeMs: HOUR, maxBytes: 640 * MiB } };
    withStore(full, (store) => {
      store.insert({ profiles: profileRows(cpuExport(T0)) });
      expect([count(store, "profiles"), count(store, "samples")]).toEqual([0, 0]);
    });
  });
});

describe("the rule of the profiles", () => {
  it("is the given rule, else the default rule in the space that the other rules leave", () => {
    expect(profileRuleOf(DEFAULT_RETENTION)).toEqual(DEFAULT_PROFILE_RULE);
    // The workflow Measure profiles gave 20,899 bytes for each profile, and the collector sends one each minute.
    expect(DEFAULT_PROFILE_RULE.maxBytes / (20_899 * 24 * 60)).toBeGreaterThan(6.5);
    expect(retentionProblems({ ...DEFAULT_RETENTION, profiles: DEFAULT_PROFILE_RULE })).toEqual([]);
    const given = { maxAgeMs: HOUR, maxBytes: MiB };
    expect(profileRuleOf({ ...DEFAULT_RETENTION, profiles: given })).toEqual(given);
    // 1000 MiB of other rules leave 24 MiB, and 1024 MiB leave none
    expect(profileRuleOf({ ...DEFAULT_RETENTION, spans: { maxAgeMs: HOUR, maxBytes: 616 * MiB } }).maxBytes).toBe(24 * MiB);
    expect(profileRuleOf({ ...DEFAULT_RETENTION, spans: { maxAgeMs: HOUR, maxBytes: 640 * MiB } }).maxBytes).toBe(0);
    expect(profileRuleOf({ ...DEFAULT_RETENTION, events: [{ pattern: "a.*", maxAgeMs: HOUR, maxBytes: 384 * MiB }] }).maxBytes).toBe(0);
  });

  it("counts a given rule in the hard limit, and the text of the rules can give it", () => {
    expect(retentionProblems({ ...DEFAULT_RETENTION, profiles: { maxAgeMs: HOUR, maxBytes: HARD_LIMIT_BYTES } }).length).toBeGreaterThan(0);
    expect(retentionProblems({ ...DEFAULT_RETENTION, profiles: { maxAgeMs: HOUR, maxBytes: 64 * MiB } })).toEqual([]);
    const text = JSON.stringify({ ...DEFAULT_RETENTION, profiles: { maxAgeMs: HOUR, maxBytes: MiB } });
    expect(retentionOf(text).profiles).toEqual({ maxAgeMs: HOUR, maxBytes: MiB });
    expect(retentionOf(JSON.stringify(DEFAULT_RETENTION)).profiles).toBeUndefined();
  });

  it("refuses a type or a unit with no characters or with too many", () => {
    expect(flameWindowProblems({ sinceMs: 0, limit: 1, type: "cpu", unit: "nanoseconds" })).toEqual([]);
    expect(flameWindowProblems({ sinceMs: 0, limit: 1, type: "", unit: "u".repeat(101) })).toHaveLength(2);
  });
});

describe("the spans of a function", () => {
  // Two profiles of 1 s: the stack of work at T0 and T0 + 10 s, and the address alone at T0 + 20 s.
  const WORK: Sample[] = [{ stackIndex: 1, values: [MS] }];
  const span = (n: number, startMs: number, durationMs: number, service = "api") => ({ trace: n, span: n, startMs, durationMs, service });
  const withSpans = <T>(run: (store: Store) => T): T =>
    withStore(undefined, (store) => {
      store.insert({ profiles: profileRows(cpuExport(T0, { id: 1, samples: WORK })) });
      store.insert({ profiles: profileRows(cpuExport(T0 + 10_000, { id: 2, samples: WORK })) });
      store.insert({ profiles: profileRows(cpuExport(T0 + 20_000, { id: 3, samples: [{ stackIndex: 3 }] })) });
      store.insert({
        spans: spanRows(
          traces([
            span(1, T0 + 200, 100), // in the first profile: 100 ms
            span(2, T0 - 500, 700), // ends in the first profile: 200 ms
            span(3, T0 + 500, 10_000), // from the first profile to the second: 500 + 500 ms
            span(4, T0 + 5000, 1000), // between the profiles
            span(5, T0 + 20_100, 100), // in the profile with no sample of work
            span(6, T0 + 300, 100, "db"), // another service
            span(7, T0 - 100, 100), // ends when the first profile starts
            span(8, T0 + 999, 0), // no length, in the first profile
            span(9, T0 + 1000, 50), // starts when the first profile ends
          ]),
        ),
      });
      return run(store);
    });
  const list = (view: FlameSpansView) => view.spans.map((s) => [Number.parseInt(s.spanId, 16), s.overlapMs]);
  const WINDOW = { sinceMs: T0 - HOUR, limit: 10, name: "work" };

  it("are the spans of the same service that overlap a profile with the function, the longest overlap first", () => {
    withSpans((store) => {
      const view = flameSpans(store.db, WINDOW);
      expect(list(view)).toEqual([[3, 1000], [2, 200], [1, 100], [8, 0]]);
      expect([view.name, view.file, view.profiles, view.read, view.windowMs]).toEqual(["work", null, 2, 2, 1000]);
      expect(view.spans[0]).toMatchObject({ service: "api", spanId: spanId(3), startMs: T0 + 500, durationMs: 10_000, resource: { "service.name": "api" } });
      expect(list(flameSpans(store.db, { ...WINDOW, limit: 1 }))).toEqual([[3, 1000]]);
    });
  });

  it("read only the profiles of the window, the service, the type and the function with its file", () => {
    withSpans((store) => {
      const file = "@scope/lib/dist/a.js";
      expect(list(flameSpans(store.db, { ...WINDOW, file }))).toHaveLength(4);
      expect(flameSpans(store.db, { ...WINDOW, file: "src/other.ts" })).toMatchObject({ file: "src/other.ts", profiles: 0, read: 0, windowMs: 0, spans: [] });
      expect(list(flameSpans(store.db, { ...WINDOW, sinceMs: T0 + 1 }))).toEqual([[3, 500]]);
      expect(list(flameSpans(store.db, { ...WINDOW, untilMs: T0 + 10_000 }))).toEqual([[3, 500], [2, 200], [1, 100], [8, 0]]);
      expect(flameSpans(store.db, { ...WINDOW, service: "db" }).spans).toEqual([]);
      expect(flameSpans(store.db, { ...WINDOW, type: "alloc_space", unit: "bytes" }).profiles).toBe(0);
      // main is in each stack, so its list has the span of the third profile also
      expect(list(flameSpans(store.db, { ...WINDOW, name: "main" })).map(([id]) => id)).toContain(5);
    });
  });

  it("read the newest profiles up to the limit, and the spans up to the look-back before a profile", () => {
    withStore(undefined, (store) => {
      const at = (i: number) => T0 + i * 60_000;
      for (let i = 0; i <= MAX_FLAME_PROFILES; i++) store.insert({ profiles: profileRows(cpuExport(at(i), { id: i + 1, samples: WORK })) });
      const last = at(MAX_FLAME_PROFILES);
      store.insert({ spans: spanRows(traces([span(1, T0 + 10, 10), span(2, at(1) - FLAME_SPAN_LOOKBACK_MS, FLAME_SPAN_LOOKBACK_MS + 5), span(3, at(1) - FLAME_SPAN_LOOKBACK_MS - 1, FLAME_SPAN_LOOKBACK_MS + 5), span(4, last, 7)])) });
      const view = flameSpans(store.db, { ...WINDOW, sinceMs: T0 });
      expect([view.profiles, view.read]).toEqual([MAX_FLAME_PROFILES + 1, MAX_FLAME_PROFILES]);
      expect(list(view)).toEqual([[4, 7], [2, 5]]);
    });
  });

  it("are the spans of the samples of the function, when the samples have span ids", () => {
    withSpans((store) => {
      const link = (n: number) => ({ traceId: n.toString(16).padStart(32, "0"), spanId: spanId(n) });
      // Span 1 has 5 ms of work in 2 stacks, span 2 has 1 ms, and span 99 is not in the store. 2 ms of work have no span.
      const samples: Sample[] = [
        { stackIndex: 1, linkIndex: 1, values: [2 * MS] },
        { stackIndex: 2, linkIndex: 1, values: [3 * MS] },
        { stackIndex: 1, linkIndex: 2, values: [MS] },
        { stackIndex: 1, linkIndex: 3, values: [2 * MS] },
        { stackIndex: 1, values: [2 * MS] },
        // The span 5 ran the address only, not work
        { stackIndex: 3, linkIndex: 4, values: [9 * MS] },
      ];
      store.insert({ profiles: profileRows(cpuExport(T0 + 100, { id: 4, links: [{}, link(1), link(2), link(99), link(5)], samples })) });

      const view = flameSpans(store.db, { ...WINDOW, sinceMs: T0 + 100, untilMs: T0 + 5000 });
      expect(view.spans.map((s) => [Number.parseInt(s.spanId, 16), s.total, s.overlapMs])).toEqual([[1, 5 * MS, 100], [2, MS, 100]]);
      expect([view.precision, view.linked, view.profiles]).toEqual(["exact", 0.8, 1]);
      expect(flameSpans(store.db, { ...WINDOW, sinceMs: T0 + 100, untilMs: T0 + 5000, limit: 1 })).toMatchObject({ linked: 0.8, spans: [{ total: 5 * MS }] });
      // The list by time window tells its precision too, and it gives no total
      const window = flameSpans(store.db, { ...WINDOW, untilMs: T0 + 100 });
      expect([window.precision, window.linked, window.spans.every((s) => s.total === null)]).toEqual(["window", 0, true]);
      // A stack with 2 spans is one stack of the profile
      expect(profiles(store.db, { sinceMs: T0 + 100, untilMs: T0 + 101, limit: 1 })[0]).toMatchObject({ stacks: 3, count: 6, total: 19 * MS });
    });
  });

  it("come from the ids that the collector of otel-ts writes", () => {
    withSpans((store) => {
      const link = { traceId: "1".padStart(32, "0"), spanId: spanId(1) };
      const callFrame = (functionName: string) => ({ functionName, scriptId: "1", url: "file:///srv/a.js", lineNumber: 1, columnNumber: 0 });
      // 4 samples of 10 ms from T0 + 200 ms: the span 1 is active in the first 25 ms
      const body = cpuProfileToOtlp(
        { nodes: [{ id: 1, callFrame: callFrame("(root)"), children: [2] }, { id: 2, callFrame: callFrame("hot") }], startTime: 0, endTime: 40_000, samples: [2, 2, 2, 2], timeDeltas: [0, 10_000, 10_000, 10_000] },
        { startTimeMs: T0 + 200, intervalUs: 10_000, resource: [{ key: "service.name", value: { stringValue: "api" } }], scope: { name: "test" }, spans: { startsUs: [0, 25_000], links: [link, undefined] } },
      );
      store.insert({ profiles: profileRows(JSON.parse(JSON.stringify(body)) as ProfilesExport) });

      const view = flameSpans(store.db, { ...WINDOW, name: "hot" });
      expect(view).toMatchObject({ precision: "exact", linked: 0.75, spans: [{ spanId: link.spanId, total: 30 * MS }] });
    });
  });

  it("have a flame graph of their own samples", () => {
    withSpans((store) => {
      const links = [{}, { traceId: "a".repeat(32), spanId: "b".repeat(16) }, { traceId: "a".repeat(32), spanId: "c".repeat(16) }];
      const samples: Sample[] = [{ stackIndex: 1, linkIndex: 1, values: [2 * MS] }, { stackIndex: 1, linkIndex: 2, values: [3 * MS] }, { stackIndex: 1, values: [4 * MS] }];
      store.insert({ profiles: profileRows(cpuExport(T0 + 100, { id: 4, links, samples })) });
      const total = (more: object) => flame(store.db, { sinceMs: T0 + 100, untilMs: T0 + 101, limit: 1, ...more }).root.total;

      expect([total({}), total({ trace: "a".repeat(32) }), total({ span: "b".repeat(16) }), total({ trace: "d".repeat(32) })]).toEqual([9 * MS, 5 * MS, 2 * MS, 0]);
      expect(flameWindowProblems({ sinceMs: 0, limit: 1, trace: "a", span: "b" })).toEqual(["trace must be a trace id of 32 hex digits", "span must be a span id of 16 hex digits"]);
      expect(flameSpans(store.db, { ...WINDOW, sinceMs: T0 + 100, untilMs: T0 + 101, trace: "d".repeat(32) })).toMatchObject({ precision: "exact", spans: [] });
    });
  });

  it("refuse a function with no name or with too many characters", () => {
    expect(flameSpansWindowProblems(WINDOW)).toEqual([]);
    expect(flameSpansWindowProblems({ ...WINDOW, name: "" })).toEqual(["name must have 1 to 1000 characters"]);
    expect(flameSpansWindowProblems({ ...WINDOW, name: "n".repeat(1001), file: "f".repeat(1001), type: "" })).toHaveLength(3);
  });

  it("have the overlap that a count of each unit of time gives, for all ranges", () => {
    const range = fc.record({ from: fc.nat(40), length: fc.integer({ min: 1, max: 12 }) }).map(({ from, length }): TimeSpan => ({ from, to: from + length }));
    fc.assert(
      fc.property(fc.array(range, { maxLength: 8 }), range, (ranges, one) => {
        const merged = mergeRanges(ranges);
        merged.slice(1).forEach((next, i) => expect(next.from).toBeGreaterThan(merged[i]!.to));
        const units = Array.from({ length: one.to - one.from }, (_, i) => one.from + i).filter((unit) => ranges.some((r) => unit >= r.from && unit < r.to)).length;
        expect(overlapOf(one, merged)).toBe(units === 0 ? undefined : units);
      }),
    );
  });
});

describe("the receiver of the profiles", () => {
  it("stores an export of profiles, refuses a bad index, and answers the queries of the profiles", async () => {
    const port = await freePort();
    const life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => T0 + 1000 }).run({ process: embeddedProcess() });
    const url = (path: string) => `http://127.0.0.1:${port}${path}`;
    const post = (body: unknown) => fetch(url("/v1development/profiles"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const sent = await post(cpuExport(T0));
      expect(sent.status).toBe(200);
      expect(await sent.json()).toEqual({});
      expect((await post(cpuExport(T0, { samples: [{ stackIndex: 99 }] }))).status).toBe(400);
      const list = (await (await fetch(url("/api/profiles"))).json()) as { total: number }[];
      expect(list.map((view) => view.total)).toEqual([7.5 * MS]);
      const graph = (await (await fetch(url("/api/flame?type=cpu&unit=nanoseconds"))).json()) as { profiles: number; root: FlameNode };
      expect([graph.profiles, graph.root.total]).toEqual([1, 7.5 * MS]);
      expect((await fetch(url("/api/flame?type="))).status).toBe(400);
      const spans = (await (await fetch(url("/api/flame/spans?name=work&file=%40scope%2Flib%2Fdist%2Fa.js"))).json()) as FlameSpansView;
      expect([spans.name, spans.file, spans.profiles, spans.windowMs, spans.spans]).toEqual(["work", "@scope/lib/dist/a.js", 1, 1000, []]);
      expect((await fetch(url("/api/flame/spans"))).status).toBe(400);
    } finally {
      await life.shutdown("the test ended");
    }
    expect(await life.done).toBe(0);
  });
});
