import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { linkSearch, readLink, withLink, type PaneLink, type ViewLink } from "./link.ts";
import { RANGE_PRESETS } from "./model.ts";
import { firstSaved, firstTab } from "./start.ts";

const hex = (length: number): fc.Arbitrary<string> => fc.string({ unit: fc.constantFrom(..."0123456789abcdefABCDEF"), minLength: length, maxLength: length });

const given = <T extends object>(fields: object): T => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as T;

/** Any valid pane of a link: each field is absent or valid, and a span comes only with a trace */
const anyPane: fc.Arbitrary<PaneLink> = fc
  .record(
    {
      tab: fc.constantFrom("logs", "traces", "metrics", "profiles"),
      service: fc.string({ minLength: 1 }),
      saved: fc.constantFrom("search", "traceql", "shape", "service-graph"),
      // A query text can hold each sign of a URL: & = ? # % + and spaces.
      logql: fc.string({ unit: fc.oneof(fc.constantFrom(..."&=?#%+ {}|\"'~"), fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 })) }),
      promql: fc.string(),
      traceql: fc.string({ unit: "grapheme" }),
      trace: hex(32),
      span: hex(16),
    },
    { requiredKeys: [] },
  )
  .map((link) => (link.trace === undefined ? { ...link, span: undefined } : link))
  .map((link) => given<PaneLink>(link));

/** An absolute range: a start and a width of at least one second. It takes the place of the preset. */
const anyAbsolute = fc.tuple(fc.integer({ min: 0, max: 4_000_000_000_000 }), fc.integer({ min: 1000, max: 400 * 86_400_000 }));

/** Any valid link: a left pane, a preset, an absolute range or none, and a right pane or none. The panes share the range. */
const anyLink: fc.Arbitrary<ViewLink> = fc
  .tuple(
    anyPane,
    fc.option(fc.constantFrom(...RANGE_PRESETS.map((p) => p.id)), { nil: undefined }),
    fc.option(anyAbsolute, { nil: undefined }),
    fc.option(anyPane, { nil: undefined }),
  )
  .map(([pane, range, absolute, split]) =>
    given<ViewLink>(absolute === undefined ? { ...pane, range, split } : { ...pane, from: absolute[0], to: absolute[0] + absolute[1], split }),
  );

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

  it("holds the right pane of a split view in one key, with the rules of the left pane", () => {
    const link = linkSearch({ tab: "logs", range: "6h", split: { tab: "metrics", promql: "up" } });
    expect(link).toBe("tab=logs&range=6h&split=tab%3Dmetrics%26promql%3Dup");
    expect(readLink(link)).toStrictEqual({ tab: "logs", range: "6h", split: { tab: "metrics", promql: "up" } });
    // The panes share the range, and a right pane has no right pane.
    expect(readLink(`split=${encodeURIComponent("range=7d&tab=alerts&trace=xyz&split=tab%3Dlogs")}`)).toStrictEqual({ split: {} });
    // An absolute range is a part of the page, not of a pane.
    expect(readLink(`from=5000&to=9000&split=${encodeURIComponent("from=1000&to=8000&tab=logs")}`)).toStrictEqual({ from: 5000, to: 9000, split: { tab: "logs" } });
    expect(withLink(`?${link}`, { tab: "logs" })).toBe("?tab=logs");
  });

  it("drops the fields that are not valid, and the keys of other uses", () => {
    const read = readLink("tab=alerts&range=2h&saved=mine&service=&trace=xyz&span=00000000abc00001&page=3");
    expect(read).toStrictEqual({});
    expect(readLink("trace=5EED00005EED00005EED00005EED0000&span=short")).toStrictEqual({ trace: "5EED00005EED00005EED00005EED0000" });
    expect(linkSearch({ span: "00000000abc00001", service: "" })).toBe("");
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
