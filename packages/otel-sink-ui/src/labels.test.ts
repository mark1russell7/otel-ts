import { describe, expect, it } from "vitest";
import { labelNameOf, labelParams, labelSelector, readLabelRows, withSelector } from "./labels.ts";
import { logqlParams, rangeOf, readLogql } from "./model.ts";
import { sampleLogs, sampleQuery } from "./sample.ts";

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const range = rangeOf("1h", NOW);

describe("the parameters of the label browser", () => {
  it("asks the route names for the keys, or for the values of one label, in the time range", () => {
    expect(labelParams(range)).toEqual({ of: "labels", since: NOW - 3_600_000, until: NOW, limit: 1000 });
    expect(labelParams(range, "http.route", "api")).toEqual({ of: "labels", since: NOW - 3_600_000, until: NOW, limit: 1000, label: "http.route", service: "api" });
  });

  it("decodes the rows of the sink and of a procedure host, and skips a row with no name", () => {
    const row = { name: "http.route", count: 3, lastMs: 5, services: ["api"] };
    expect(readLabelRows([row, { count: 1 }])).toEqual([row]);
    expect(readLabelRows({ names: [row] })).toEqual([row]);
  });
});

describe("the LogQL label of an attribute key", () => {
  it("gives the key with each dot as _, and nothing for a key that a label cannot name or that reads the service", () => {
    expect(["http.route", "code.function", "user_id", "_x"].map(labelNameOf)).toEqual(["http_route", "code_function", "user_id", "_x"]);
    expect(["queue-depth", "1st", "a b", "", "service", "service.name", "service_name"].map(labelNameOf)).toEqual(Array(7).fill(undefined));
  });
});

describe("the selector text of the picked values", () => {
  it("gives = for one value and =~ with the values in order for more, the label service first", () => {
    expect(labelSelector([{ label: "service", values: ["checkout"] }])).toBe('{service="checkout"}');
    expect(labelSelector([{ label: "service", values: ["inventory", "checkout"] }])).toBe('{service=~"checkout|inventory"}');
    expect(
      labelSelector([
        { label: "http_route", values: ["/cart"] },
        { label: "code_function", values: ["handler2", "handler1"] },
        { label: "service", values: ["checkout"] },
      ]),
    ).toBe('{service="checkout", code_function=~"handler1|handler2", http_route="/cart"}');
  });

  it("escapes the special characters of a pattern in =~, and quotes each value as a LogQL text", () => {
    expect(labelSelector([{ label: "route", values: ['say "hi"'] }])).toBe('{route="say \\"hi\\""}');
    expect(labelSelector([{ label: "route", values: ["a.b", "c|d(e)"] }])).toBe('{route=~"a\\\\.b|c\\\\|d\\\\(e\\\\)"}');
  });

  it("gives no selector with no value, and one matcher for two picks of one label", () => {
    expect(labelSelector([])).toBe("");
    expect(labelSelector([{ label: "service", values: [] }])).toBe("");
    expect(labelSelector([{ label: "x", values: ["1"] }, { label: "x", values: ["1", "2"] }])).toBe('{x=~"1|2"}');
  });
});

describe("the selector in a query", () => {
  it("replaces the first selector, and keeps the line filters and the range function", () => {
    expect(withSelector('{service="api"} |= "503"', '{service="web"}')).toBe('{service="web"} |= "503"');
    expect(withSelector('sum by (service) (count_over_time({service=~".+"}[5m]))', '{x="1"}')).toBe('sum by (service) (count_over_time({x="1"}[5m]))');
  });

  it("skips the braces in a quoted text, and gives the selector alone for a query with no selector", () => {
    expect(withSelector('{a="}"} | line_format "{{.body}}"', '{b="2"}')).toBe('{b="2"} | line_format "{{.body}}"');
    expect(withSelector('{a="x\\"}"}', '{b="2"}')).toBe('{b="2"}');
    expect(withSelector("", '{b="2"}')).toBe('{b="2"}');
    expect(withSelector('|= "x"', '{b="2"}')).toBe('{b="2"}');
    expect(withSelector("{unclosed", '{b="2"}')).toBe('{b="2"}');
  });
});

describe("the labels of the sample", () => {
  const query = sampleQuery(NOW);

  it("gives the keys of the sample log records, the values of a key and the services, each with its count", async () => {
    const all = sampleLogs(NOW).filter((r) => r.timeMs >= range.fromMs && r.timeMs < range.toMs);
    const keys = readLabelRows(await query("names", labelParams(range)));
    // Each key counts the records that have it. Some records also have the context keys.
    const withKey = (name: string): number => all.filter((r) => Object.hasOwn(r.attributes, name)).length;
    expect(keys.map((k) => [k.name, k.count])).toEqual(["client.address", "code.function", "enduser.id", "request.id", "session.id", "workspace"].map((name) => [name, withKey(name)]));
    expect(withKey("code.function")).toBe(all.length);
    expect(withKey("request.id")).toBeGreaterThan(0);
    const values = readLabelRows(await query("names", labelParams(range, "code.function")));
    expect(values.map((v) => v.name)).toEqual(["handler0", "handler1", "handler2", "handler3"]);
    expect(values.reduce((sum, v) => sum + v.count, 0)).toBe(all.length);
    const services = readLabelRows(await query("names", labelParams(range, "service", "gateway")));
    expect(services.map((s) => s.name)).toEqual(["gateway"]);
  });

  it("runs the selector of two picked values of two labels", async () => {
    const selector = labelSelector([
      { label: "service", values: ["checkout", "inventory"] },
      { label: labelNameOf("code.function") ?? "", values: ["handler1"] },
    ]);
    const result = readLogql(await query("logql", logqlParams({ range, query: selector })));
    const rows = result?.kind === "logs" ? result.rows : [];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => ["checkout", "inventory"].includes(r.service) && r.attributes["code.function"] === "handler1")).toBe(true);
  });
});
