import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { linkSearch, readLink, withLink, type ViewLink } from "./link.ts";
import { RANGE_PRESETS } from "./model.ts";
import { REFRESH_INTERVALS } from "./refresh.ts";
import { firstSaved, firstTab } from "./start.ts";

const hex = (length: number): fc.Arbitrary<string> => fc.string({ unit: fc.constantFrom(..."0123456789abcdefABCDEF"), minLength: length, maxLength: length });

/** Any valid link: each field is absent or valid, and a span comes only with a trace */
const anyLink: fc.Arbitrary<ViewLink> = fc
  .record(
    {
      tab: fc.constantFrom("logs", "traces", "metrics", "profiles"),
      service: fc.string({ minLength: 1 }),
      range: fc.constantFrom(...RANGE_PRESETS.map((p) => p.id)),
      refresh: fc.constantFrom(...REFRESH_INTERVALS.filter((i) => i.ms > 0).map((i) => i.id)),
      zone: fc.constantFrom("utc", "Europe/Berlin", "America/New_York", "Asia/Kolkata"),
      saved: fc.constantFrom("search", "traceql", "shape"),
      // A query text can hold each sign of a URL: & = ? # % + and spaces.
      logql: fc.string({ unit: fc.oneof(fc.constantFrom(..."&=?#%+ {}|\"'~"), fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 })) }),
      promql: fc.string(),
      traceql: fc.string({ unit: "grapheme" }),
      trace: hex(32),
      span: hex(16),
      // An absolute range: a start and a width of at least one second. It takes the place of the preset.
      absolute: fc.tuple(fc.integer({ min: 0, max: 4_000_000_000_000 }), fc.integer({ min: 1000, max: 400 * 86_400_000 })),
    },
    { requiredKeys: [] },
  )
  .map(({ absolute, ...link }) => (absolute === undefined ? link : { ...link, range: undefined, from: absolute[0], to: absolute[0] + absolute[1] }))
  .map((link) => (link.trace === undefined ? { ...link, span: undefined } : link))
  .map((link) => Object.fromEntries(Object.entries(link).filter(([, v]) => v !== undefined)) as ViewLink);

describe("the shareable link", () => {
  it("gives the same view back from the link of each view", () => {
    fc.assert(
      fc.property(anyLink, (link) => {
        expect(readLink(linkSearch(link))).toStrictEqual(link);
        expect(readLink(`?${linkSearch(link)}`)).toStrictEqual(link);
      }),
      { seed: seedOf("otel-sink-ui: the link of a view gives the same view"), numRuns: 500 },
    );
  });

  it("keeps the other keys of the page, and replaces the keys of an older link", () => {
    fc.assert(
      fc.property(anyLink, anyLink, (older, link) => {
        const search = withLink(`?mode=light&now=1764946800000&${linkSearch(older)}`, link);
        const params = new URLSearchParams(search);
        expect([params.get("mode"), params.get("now")]).toEqual(["light", "1764946800000"]);
        expect(readLink(search)).toStrictEqual(link);
      }),
      { seed: seedOf("otel-sink-ui: a link keeps the keys of the page"), numRuns: 300 },
    );
  });

  it("writes the fields in one order, so one view has one link", () => {
    const link = linkSearch({ span: "00000000abc00001", trace: "5eed00005eed00005eed00005eed0000", traceql: "{ status = error }", range: "6h", service: "checkout", tab: "traces" });
    expect(link).toBe("tab=traces&service=checkout&range=6h&traceql=%7B+status+%3D+error+%7D&trace=5eed00005eed00005eed00005eed0000&span=00000000abc00001");
    expect(withLink("", {})).toBe("");
    expect(withLink("?tab=logs&mode=light", {})).toBe("?mode=light");
  });

  it("drops the fields that are not valid, and the keys of other uses", () => {
    const read = readLink("tab=nothing&range=2h&saved=mine&service=&trace=xyz&span=00000000abc00001&page=3");
    expect(read).toStrictEqual({});
    expect(readLink("trace=5EED00005EED00005EED00005EED0000&span=short")).toStrictEqual({ trace: "5EED00005EED00005EED00005EED0000" });
    expect(linkSearch({ span: "00000000abc00001", service: "" })).toBe("");
  });

  it("reads and writes the id of a calendar range as the range", () => {
    expect(linkSearch({ tab: "logs", range: "week" })).toBe("tab=logs&range=week");
    expect(readLink("range=today").range).toBe("today");
    expect(readLink("range=fortnight").range).toBeUndefined();
  });

  it("writes an absolute range as from and to in place of the preset", () => {
    const fromMs = Date.UTC(2026, 11, 5, 14, 0, 0);
    expect(linkSearch({ tab: "logs", range: "6h", from: fromMs, to: fromMs + 3_600_000 })).toBe(`tab=logs&from=${fromMs}&to=${fromMs + 3_600_000}`);
    expect(readLink(`range=6h&from=${fromMs}&to=${fromMs + 3_600_000}`)).toStrictEqual({ from: fromMs, to: fromMs + 3_600_000 });
  });

  it("drops an absolute range that is not a valid pair, and keeps the preset", () => {
    for (const bad of ["from=1000", "to=5000", "from=5000&to=4000", "from=5000&to=5500", "from=-1&to=5000", "from=1e3&to=5000", "from=now-1h&to=now"]) {
      expect(readLink(`range=6h&${bad}`)).toStrictEqual({ range: "6h" });
    }
    expect(linkSearch({ range: "6h", from: 5000 })).toBe("range=6h");
    expect(linkSearch({ range: "6h", from: 5000, to: 5500 })).toBe("range=6h");
  });

  it("opens the tab and the saved view of the link with the rules of the first state", () => {
    const link = readLink(linkSearch({ traceql: "{ }" }));
    expect([firstTab(link), firstSaved(link)]).toEqual(["traces", "traceql"]);
    expect(firstTab(readLink("promql=up"))).toBe("metrics");
  });
});

describe("the refresh and the zone of a link", () => {
  it("writes and reads the refresh interval and the zone", () => {
    const link: ViewLink = { tab: "metrics", range: "3h", refresh: "30s", zone: "Europe/Berlin" };
    expect(linkSearch(link)).toBe("tab=metrics&range=3h&refresh=30s&zone=Europe%2FBerlin");
    expect(readLink(linkSearch(link))).toStrictEqual(link);
  });

  it("writes no key for refresh off and for the zone of the browser", () => {
    expect(linkSearch({ tab: "logs", refresh: "off", zone: "browser" })).toBe("tab=logs");
  });

  it("drops an interval or a zone that it does not know", () => {
    expect(readLink("refresh=off&zone=browser")).toStrictEqual({});
    expect(readLink("refresh=3s&zone=Mars%2FOlympus")).toStrictEqual({});
    expect(readLink("zone=utc")).toStrictEqual({ zone: "utc" });
  });
});
