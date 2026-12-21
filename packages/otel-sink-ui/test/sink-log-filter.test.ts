import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attributeLabel, filterValue, resourceLabel, withLabelFilter, type LabelFilter } from "../src/log-filter.ts";
import { logql } from "../../otel-sink/src/logql.ts";
import { logRows } from "../../otel-sink/src/otlp.ts";
import { openStore, type Store } from "../../otel-sink/src/store.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

type Value = string | number | boolean;

/** The OTLP value of an attribute value */
const anyValue = (value: Value) =>
  typeof value === "string"
    ? { stringValue: value }
    : typeof value === "boolean"
      ? { boolValue: value }
      : Number.isInteger(value)
        ? { intValue: String(value) }
        : { doubleValue: value };

/** One log record of one service with the attributes, as an OTLP export */
const exportOf = (service: string, attributes: Readonly<Record<string, Value>>, timeMs: number) => ({
  resourceLogs: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
      scopeLogs: [
        {
          logRecords: [
            {
              timeUnixNano: String(BigInt(timeMs) * 1_000_000n),
              body: { stringValue: "a record" },
              attributes: Object.entries(attributes).map(([key, value]) => ({ key, value: anyValue(value) })),
            },
          ],
        },
      ],
    },
  ],
});

/** The keys of the property: few parts, so that `a.b` and `a_b` occur together often */
const keyArb = fc
  .array(fc.constantFrom("a", "b", "x1"), { minLength: 1, maxLength: 3 })
  .chain((parts) => fc.array(fc.constantFrom(".", "_"), { minLength: parts.length - 1, maxLength: parts.length - 1 }).map((seps) => parts.map((p, i) => (i === 0 ? p : `${seps[i - 1]}${p}`)).join("")));
const valueArb: fc.Arbitrary<Value> = fc.oneof(fc.string({ maxLength: 6 }), fc.boolean(), fc.integer({ min: -1000, max: 1000 }), fc.double({ noNaN: true, noDefaultInfinity: true }));

describe("the label filters of the details of a log record", () => {
  it("adds a filter to a query, and starts a new query from the service when there is no query", () => {
    const filter: LabelFilter = { label: "code_function", op: "=", value: "handler0" };
    expect(withLabelFilter(undefined, filter, "checkout")).toBe('{service="checkout"} | code_function="handler0"');
    expect(withLabelFilter("  ", filter, "")).toBe('{service=~".+"} | code_function="handler0"');
    expect(withLabelFilter('{service="api"} |= "error"', { ...filter, op: "!=" }, "")).toBe('{service="api"} |= "error" | code_function!="handler0"');
  });

  it("does not add a filter two times, and replaces the filter of the other operator", () => {
    const filter: LabelFilter = { label: "service", op: "=", value: 'a "b"' };
    const once = withLabelFilter('{service=~".+"}', filter, "");
    expect(once).toBe('{service=~".+"} | service="a \\"b\\""');
    expect(withLabelFilter(once, filter, "")).toBe(once);
    expect(withLabelFilter(once, { ...filter, op: "!=" }, "")).toBe('{service=~".+"} | service!="a \\"b\\""');
  });

  it("filters only a value that a sink compares, and only the service of a resource", () => {
    expect([filterValue("x"), filterValue(true), filterValue(3), filterValue(null), filterValue({}), filterValue([1]), filterValue(Number.NaN), filterValue(0.1)]).toEqual(["x", "true", "3", undefined, undefined, undefined, undefined, undefined]);
    expect([resourceLabel("service.name"), resourceLabel("host.name")]).toEqual(["service", undefined]);
    expect([attributeLabel("http.route", ["http.route"]), attributeLabel("http.route", ["http.route", "http_route"]), attributeLabel("a.b_c", ["a.b_c"]), attributeLabel("service.name", ["service.name"]), attributeLabel("a-b", ["a-b"])]).toEqual([
      "http_route",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  describe("against the sink", () => {
    let store: Store;
    beforeAll(() => {
      store = openStore(":memory:");
    });
    afterAll(() => store.close());

    /** The services of the records that the sink keeps for a query */
    const kept = (query: string, sinceMs: number): readonly string[] =>
      (logql(store.db, { sinceMs, untilMs: sinceMs + 1, limit: 10, query }, NOW) as { records: readonly { service: string }[] }).records.map((r) => r.service);

    it("keeps the record for 'filter for' and drops it for 'filter out', for each value with a filter", () => {
      let n = 0;
      for (const seed of seedsFrom(process.env["SEED"], [seedOf("log-details-label-filters")]))
        fc.assert(
          fc.property(fc.dictionary(keyArb, valueArb, { minKeys: 1, maxKeys: 5 }), (attributes) => {
            // Each case has its own service and time, so it sees only its own record.
            n += 1;
            const service = `svc${n}`;
            const timeMs = NOW - n;
            store.insert({ logs: logRows(exportOf(service, attributes, timeMs)) });
            const keys = Object.keys(attributes);
            for (const key of keys) {
              const label = attributeLabel(key, keys);
              const value = filterValue(attributes[key]);
              if (label === undefined || value === undefined) continue;
              const filterFor = withLabelFilter(undefined, { label, op: "=", value }, service);
              const filterOut = withLabelFilter(undefined, { label, op: "!=", value }, service);
              expect(kept(filterFor, timeMs), filterFor).toEqual([service]);
              expect(kept(filterOut, timeMs), filterOut).toEqual([]);
            }
          }),
          { seed, numRuns: 200 },
        );
    });
  });
});
