import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { linkSearch, readLink, withLink, type ViewLink } from "./link.ts";
import { RANGE_PRESETS } from "./model.ts";
import { firstSaved, firstTab } from "./start.ts";

const hex = (length: number): fc.Arbitrary<string> => fc.string({ unit: fc.constantFrom(..."0123456789abcdefABCDEF"), minLength: length, maxLength: length });

/** Any valid link: each field is absent or valid, and a span comes only with a trace */
const anyLink: fc.Arbitrary<ViewLink> = fc
  .record(
    {
      tab: fc.constantFrom("logs", "traces", "metrics", "profiles"),
      service: fc.string({ minLength: 1 }),
      range: fc.constantFrom(...RANGE_PRESETS.map((p) => p.id), "1764946800000-1764946860000"),
      saved: fc.constantFrom("search", "traceql", "shape"),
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
    const read = readLink("tab=alerts&range=2h&saved=mine&service=&trace=xyz&span=00000000abc00001&page=3");
    expect(read).toStrictEqual({});
    expect(readLink("trace=5EED00005EED00005EED00005EED0000&span=short")).toStrictEqual({ trace: "5EED00005EED00005EED00005EED0000" });
    expect(linkSearch({ span: "00000000abc00001", service: "" })).toBe("");
  });

  it("opens the tab and the saved view of the link with the rules of the first state", () => {
    const link = readLink(linkSearch({ traceql: "{ }" }));
    expect([firstTab(link), firstSaved(link)]).toEqual(["traces", "traceql"]);
    expect(firstTab(readLink("promql=up"))).toBe("metrics");
  });
});
