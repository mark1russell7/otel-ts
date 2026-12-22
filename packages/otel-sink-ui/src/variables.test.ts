import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { panelRequest, readDashboard, type DashboardPanel } from "./dashboard.ts";
import {
  ALL,
  AUTO,
  applyFilters,
  builtinValues,
  dependents,
  fillTitle,
  fillValue,
  fillValuesOf,
  fillVariables,
  fitValue,
  FORMATS,
  initialState,
  loadOrder,
  optionsOfAnswer,
  readVariableLink,
  readVariables,
  repeatValuesOf,
  resolveVariables,
  variableRequest,
  writeVariableLink,
  type AdhocFilter,
  type DashboardVariable,
  type VariableRequest,
  type VariableValue,
} from "./variables.ts";

const RANGE = { fromMs: 1_000_000, toMs: 4_600_000 };

/** A dashboard with a variable of each kind, in the JSON model of Grafana. `service` is chained on `env`. */
const GRAFANA = {
  title: "Variables",
  templating: {
    list: [
      { name: "env", type: "custom", query: "prod, dev,stage", current: { text: "prod", value: "prod" }, includeAll: true, allValue: ".*" },
      { name: "service", type: "query", datasource: { type: "prometheus" }, query: { query: 'label_values(http_requests_total{env=~"$env"}, service)' }, multi: true, includeAll: true, refresh: 2, sort: 1, current: { value: ["$__all"] } },
      { name: "step", type: "interval", query: "1m,5m,1h", auto: true, auto_count: 20, auto_min: "30s", current: { value: "5m" } },
      { name: "team", type: "constant", query: "core", hide: 2 },
      { name: "route", type: "textbox", query: "/api", label: "Route" },
      { name: "filters", type: "adhoc", filters: [{ key: "region", operator: "=", value: "eu" }] },
      { name: "logs", type: "query", datasource: { type: "loki" }, query: "label_values(level)" },
    ],
  },
  panels: [],
};

/** A series answer of the sink with these label sets */
const seriesAnswer = (labels: readonly Record<string, string>[]): unknown => ({ kind: "series", stepMs: 60_000, truncated: false, series: labels.map((one) => ({ labels: one, points: [] })) });

const byName = (variables: readonly DashboardVariable[], name: string): DashboardVariable => {
  const found = variables.find((variable) => variable.name === name);
  if (found === undefined) throw new Error(`no variable ${name}`);
  return found;
};

describe("the read of the variables", () => {
  it("reads a variable of each kind from the JSON model of Grafana", () => {
    const { variables, problems } = readVariables(GRAFANA);
    expect(problems).toEqual([]);
    expect(variables.map((variable) => `${variable.name}:${variable.kind}`)).toEqual(["env:custom", "service:query", "step:interval", "team:constant", "route:textbox", "filters:adhoc", "logs:query"]);
    expect(byName(variables, "env")).toMatchObject({ options: ["prod", "dev", "stage"], current: "prod", includeAll: true, allValue: ".*", multi: false });
    expect(byName(variables, "service")).toMatchObject({ multi: true, includeAll: true, refresh: "range", sort: "asc", current: [ALL], deps: ["env"], query: { lang: "promql" } });
    expect(byName(variables, "step")).toMatchObject({ auto: true, autoCount: 20, autoMinMs: 30_000, current: "5m" });
    expect(byName(variables, "team")).toMatchObject({ current: "core", hide: "variable" });
    expect(byName(variables, "route")).toMatchObject({ current: "/api", label: "Route" });
    expect(byName(variables, "filters").current).toEqual([{ key: "region", op: "=", value: "eu" }]);
    expect(byName(variables, "logs").query).toEqual({ lang: "logql", text: "label_values(level)" });
  });

  it("skips a variable in a loop of names, a bad name, an unknown kind and a second variable of one name", () => {
    const { variables, problems } = readVariables({
      templating: {
        list: [
          { name: "a", type: "query", query: "label_values(up{x=\"$b\"}, a)" },
          { name: "b", type: "query", query: "label_values(up{x=\"$a\"}, b)" },
          { name: "self", type: "query", query: "label_values(up{x=\"$self\"}, y)" },
          { name: "1bad", type: "custom", query: "x" },
          { name: "odd", type: "datasource" },
          { name: "c", type: "custom", query: "x" },
          { name: "c", type: "custom", query: "y" },
          { name: "d", type: "query", query: "up" },
          { name: "e", type: "custom", query: "" },
          { name: "f", type: "custom", query: "x", allValue: "a b" },
        ],
      },
    });
    expect(variables.map((variable) => variable.name)).toEqual(["c"]);
    expect(problems).toHaveLength(8);
    expect(problems.join("\n")).toMatch(/a, b name each other in a loop/);
    expect(problems.join("\n")).toMatch(/self name each other in a loop/);
  });

  it("reads the variables that it gives, so a saved dashboard keeps its variables (property)", () => {
    const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
    fc.assert(
      fc.property(fc.shuffledSubarray(GRAFANA.templating.list), (list) => {
        const first = readVariables({ templating: { list } });
        const again = readVariables({ templating: json(first.variables) });
        expect(again.problems).toEqual([]);
        expect(again.variables).toEqual(first.variables);
        const saved = readDashboard(json(readDashboard({ title: "Saved", templating: { list }, panels: [] }).dashboard));
        expect(saved.dashboard.templating).toEqual(first.variables);
      }),
      { seed: seedOf("otel-sink-ui variables read their own form"), numRuns: 100 },
    );
  });

  it("reads a dashboard with no templating as no variables, and a repeat by an unknown name as no repeat", () => {
    const read = readDashboard({ panels: [{ id: "p", type: "stat", repeat: "nope", gridPos: { x: 0, y: 0, w: 6, h: 4 } }] });
    expect(read.dashboard.templating).toEqual([]);
    expect(read.dashboard.panels[0]).not.toHaveProperty("repeat");
    expect(read.problems).toEqual(["panel p repeats by the variable nope, which the dashboard does not have"]);
  });
});

describe("chained variables", () => {
  const { variables } = readVariables({
    templating: {
      list: [
        { name: "route", type: "query", query: 'label_values(http_requests_total{service=~"$service"}, route)' },
        { name: "service", type: "query", query: 'label_values(http_requests_total{env="$env"}, service)', multi: true },
        { name: "env", type: "custom", query: "prod,dev" },
        { name: "free", type: "textbox", query: "x" },
      ],
    },
  });

  it("loads each variable after the variables that it names", () => {
    const order = loadOrder(variables);
    expect(order.indexOf("env")).toBeLessThan(order.indexOf("service"));
    expect(order.indexOf("service")).toBeLessThan(order.indexOf("route"));
    expect([...dependents(variables, "env")].sort()).toEqual(["route", "service"]);
    expect([...dependents(variables, "route")]).toEqual([]);
  });

  it("runs the query of a dependent with the values of the variables before it, and fits each value to the options", async () => {
    const seen: string[] = [];
    const answers: Record<string, readonly Record<string, string>[]> = {
      service: [{ service: "api" }, { service: "web" }],
      route: [{ route: "/a" }, { route: "/b" }],
    };
    const load = async (variable: DashboardVariable, request: VariableRequest): Promise<readonly string[]> => {
      seen.push(String(request.params["query"]));
      return optionsOfAnswer(seriesAnswer(answers[variable.name] ?? []), request.label, variable.regex, variable.sort);
    };
    const first = await resolveVariables(variables, initialState(variables, { service: ["web", "gone"] }), new Set(variables.map((v) => v.name)), RANGE, load);
    expect(seen).toEqual(['count by (service) (http_requests_total{env="prod"})', 'count by (route) (http_requests_total{service=~"web"})']);
    expect(first.values).toEqual({ route: "/a", service: ["web"], env: "prod", free: "x" });
    seen.length = 0;
    const picked = { ...first, values: { ...first.values, service: ["api", "web"], env: "dev" } };
    const second = await resolveVariables(variables, picked, dependents(variables, "env"), RANGE, load);
    expect(seen).toEqual(['count by (service) (http_requests_total{env="dev"})', 'count by (route) (http_requests_total{service=~"(api|web)"})']);
    expect(second.values["service"]).toEqual(["api", "web"]);
  });

  it("keeps the old options of a failed load, and tells the error", async () => {
    const errors: string[] = [];
    const state = { values: { env: "prod", service: ["api"], route: "/a", free: "x" }, options: { service: ["api"], route: ["/a"], env: ["prod", "dev"] } };
    const next = await resolveVariables(variables, state, new Set(["service"]), RANGE, () => Promise.reject(new Error("down")), (variable, error) => errors.push(`${variable.name}: ${(error as Error).message}`));
    expect(errors).toEqual(["service: down"]);
    expect(next.options["service"]).toEqual(["api"]);
    expect(next.values["service"]).toEqual(["api"]);
  });
});

describe("the values of the variables", () => {
  const custom = { kind: "custom" as const, multi: false, includeAll: true, current: "dev" };

  it("fits a value to the options: the value, else the value of the dashboard, else All or the first option", () => {
    expect(fitValue(custom, "prod", ["prod", "dev"])).toBe("prod");
    expect(fitValue(custom, "gone", ["prod", "dev"])).toBe("dev");
    expect(fitValue({ ...custom, current: "gone" }, "gone", ["prod", "dev"])).toBe(ALL);
    expect(fitValue({ ...custom, includeAll: false, current: "gone" }, "gone", ["prod", "dev"])).toBe("prod");
    expect(fitValue({ ...custom, multi: true }, ["prod", ALL], ["prod"])).toEqual([ALL]);
    expect(fitValue(custom, "kept", [])).toBe("kept");
  });

  it("gives All as the text allValue or each option, and auto as an interval of the time range", () => {
    const base = { kind: "custom" as const, autoCount: 30, autoMinMs: 10_000 };
    expect(fillValue({ ...base, allValue: ".+" }, ALL, ["a", "b"], 0)).toEqual({ raw: ".+" });
    expect(fillValue(base, [ALL], ["a", "b"], 0)).toEqual(["a", "b"]);
    expect(fillValue(base, ALL, [], 0)).toEqual({ raw: ".*" });
    expect(fillValue({ ...base, kind: "interval" }, AUTO, [], 3_600_000)).toBe("2m");
    expect(fillValue({ ...base, kind: "interval" }, [AUTO, "5m"], [], 600_000)).toEqual(["30s", "5m"]);
  });

  it("puts the built-in values of the time range into a query", () => {
    expect(builtinValues(RANGE)).toMatchObject({ __range: "3600s", __range_s: "3600", __interval: "1m", __interval_ms: "60000", __rate_interval: "75s", __from: "1000000" });
    expect(fillVariables("rate(x[$__rate_interval])[$__range:${__interval}]", builtinValues(RANGE))).toBe("rate(x[75s])[3600s:1m]");
  });

  it("puts each format of Grafana into a query", () => {
    const values = { many: ["a", "b"], one: "a", all: { raw: ".*" } };
    const cases: Record<string, [string, string]> = {
      default: ["$many", "(a|b)"],
      regex: ["${many:regex}", "(a|b)"],
      pipe: ["${many:pipe}", "a|b"],
      csv: ["${many:csv}", "a,b"],
      raw: ["${many:raw}", "a,b"],
      text: ["${many:text}", "a + b"],
      glob: ["${many:glob}", "{a,b}"],
      json: ["${many:json}", '["a","b"]'],
      doublequote: ["${many:doublequote}", '"a","b"'],
      singlequote: ["${many:singlequote}", "'a','b'"],
      queryparam: ["${many:queryparam}", "var-many=a&var-many=b"],
      square: ["[[many]]", "(a|b)"],
      one: ["$one ${one:json} ${one:doublequote}", 'a "a" "a"'],
      all: ["$all ${all:csv}", ".* .*"],
      unknown: ["$nope ${nope:csv}", "$nope ${nope:csv}"],
    };
    for (const [name, [text, want]] of Object.entries(cases)) expect(fillVariables(text, values), name).toBe(want);
    expect(FORMATS.every((format) => Object.hasOwn(cases, format))).toBe(true);
  });

  it("puts the values into a title, with All as the word All", () => {
    expect(fillTitle("$service on ${env} [[x]]", { service: ["api", "web"], env: ALL })).toBe("api, web on All [[x]]");
  });

  it("reads the options of a query variable from the labels of the series, with the regex and the sort", () => {
    const answer = seriesAnswer([{ service: "web-2" }, { service: "api-10" }, { service: "api-9" }, { service: "a b" }, { other: "x" }, { service: "web-2" }]);
    expect(optionsOfAnswer(answer, "service")).toEqual(["api-9", "api-10", "web-2"]);
    expect(optionsOfAnswer(answer, "service", "^(api)-", "desc")).toEqual(["api"]);
    expect(() => optionsOfAnswer({ kind: "logs", records: [] }, "service")).toThrow(/metric query/);
  });

  it("makes the request of a query variable, with label_values in LogQL", () => {
    const { variables } = readVariables(GRAFANA);
    const request = variableRequest(byName(variables, "logs"), {}, RANGE);
    expect(request).toMatchObject({ route: "logql", label: "level", params: { query: 'count by (level) (count_over_time({level=~".+"}[3600s]))' } });
    expect(variableRequest(byName(variables, "env"), {}, RANGE)).toBeUndefined();
  });

  it("gives the values of a repeat: the picked values, with All as each option", () => {
    expect(repeatValuesOf([ALL], ["a", "b"])).toEqual(["a", "b"]);
    expect(repeatValuesOf(["b", "b", ""], ["a", "b"])).toEqual(["b"]);
    expect(repeatValuesOf([{ key: "k", op: "=", value: "v" }], ["a"])).toEqual([]);
  });
});

describe("ad hoc filters", () => {
  const filters: AdhocFilter[] = [
    { key: "region", op: "=", value: "eu" },
    { key: "pod", op: "=~", value: "web-1" },
  ];

  it("puts the filters into each selector with braces, and not into a string", () => {
    expect(applyFilters('sum(rate(x{a="}{"}[5m])) / sum(y{})', filters)).toBe('sum(rate(x{a="}{",region="eu",pod=~"web-1"}[5m])) / sum(y{region="eu",pod=~"web-1"})');
    expect(applyFilters('{service="api"} |= "{x}"', filters.slice(0, 1))).toBe('{service="api",region="eu"} |= "{x}"');
    expect(applyFilters("up", filters)).toBe("up");
    expect(applyFilters("x{a='b',}", [])).toBe("x{a='b',}");
  });

  it("puts the filters, the values and the scope of a copy into the request of a panel", () => {
    const panel: DashboardPanel = { id: "p", type: "timeseries", title: "", gridPos: { x: 0, y: 0, w: 12, h: 8 }, options: {}, query: { lang: "promql", text: 'sum by (route) (rate(http_requests_total{service=~"$service",env="$env"}[$__rate_interval]))' }, scopedVars: { env: "dev" } };
    const request = panelRequest(panel, RANGE, { service: ["api", "web"], env: "prod" }, filters.slice(0, 1));
    expect(request?.params["query"]).toBe('sum by (route) (rate(http_requests_total{service=~"(api|web)",env="dev",region="eu"}[75s]))');
  });

  it("keeps each selector and string of a query, and adds the filters to each selector (property)", () => {
    const label = fc.constantFrom("a", "service", "le");
    const text = fc.constantFrom("x", "a b", "}{", "\\\"");
    const selector = fc.tuple(label, text).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
    const part = fc.oneof(
      fc.array(selector, { maxLength: 3 }).map((list) => `m{${list.join(",")}}`),
      fc.constantFrom(" + ", "sum(", ")", "[5m]", " |= \"{z}\" "),
    );
    fc.assert(
      fc.property(fc.array(part, { maxLength: 8 }), (parts) => {
        const query = parts.join("");
        const out = applyFilters(query, [{ key: "k", op: "!=", value: "v" }]);
        const count = (s: string, of: string): number => s.split(of).length - 1;
        expect(count(out, 'k!="v"')).toBe(count(query, "m{"));
        expect(out.replaceAll(/,?k!="v"/g, "")).toBe(query);
      }),
      { seed: seedOf("otel-sink-ui variables filters"), numRuns: 300 },
    );
  });
});

describe("the fill of the variables (property)", () => {
  const safeValue = fc.stringMatching(/^[A-Za-z0-9_.:/@-]{1,12}$/);
  const unsafe = fc.tuple(safeValue, fc.constantFrom('"', "'", " ", "{", "}", "\\", "\n", "`"), safeValue).map(([a, bad, b]) => `${a}${bad}${b}`);
  const format = fc.constantFrom(undefined, ...FORMATS);
  const reference = (name: string, form: string | undefined): string => (form === undefined ? `$${name}` : `\${${name}:${form}}`);

  it("gives each value back from the text of each format", () => {
    fc.assert(
      fc.property(fc.uniqueArray(safeValue, { minLength: 1, maxLength: 6 }), format, (values, form) => {
        const out = fillVariables(`<${reference("x", form)}>`, { x: values }).slice(1, -1);
        const single = values.length === 1;
        const back: Record<string, () => unknown> = {
          regex: () => (single ? [out] : out.slice(1, -1).split("|")),
          pipe: () => out.split("|"),
          csv: () => out.split(","),
          raw: () => out.split(","),
          text: () => out.split(" + "),
          glob: () => (single ? [out] : out.slice(1, -1).split(",")),
          json: () => JSON.parse(out) as unknown,
          doublequote: () => out.split(",").map((one) => one.slice(1, -1)),
          singlequote: () => out.split(",").map((one) => one.slice(1, -1)),
          queryparam: () => new URLSearchParams(out).getAll("var-x"),
        };
        expect((back[form ?? "regex"] ?? back["regex"])?.()).toEqual(values);
      }),
      { seed: seedOf("otel-sink-ui variables formats"), numRuns: 400 },
    );
  });

  it("never puts a quote, a space, a brace or a backslash of a value into a query", () => {
    fc.assert(
      fc.property(fc.oneof(unsafe, fc.array(fc.oneof(safeValue, unsafe), { minLength: 1, maxLength: 4 })), format, (value, form) => {
        const text = `up{x=~"${reference("x", form)}"}`;
        const out = fillVariables(text, { x: value });
        const list = Array.isArray(value) ? value : [value];
        if (list.every((one) => /^[A-Za-z0-9_.:/@-]*$/.test(one))) return;
        expect(out).toBe(text);
      }),
      { seed: seedOf("otel-sink-ui variables unsafe"), numRuns: 400 },
    );
  });

  it("fills a name only with its own value, and keeps each other name", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.stringMatching(/^[a-z][a-z0-9_]{0,6}$/), safeValue, { maxKeys: 4 }), fc.stringMatching(/^[a-z][a-z0-9_]{0,6}$/), (values, other) => {
        fc.pre(!Object.hasOwn(values, other));
        const text = [...Object.keys(values).map((name) => `\${${name}}`), `$${other}`].join(" ");
        expect(fillVariables(text, values)).toBe([...Object.values(values), `$${other}`].join(" "));
      }),
      { seed: seedOf("otel-sink-ui variables names"), numRuns: 200 },
    );
  });
});

describe("the variables in the link", () => {
  const { variables } = readVariables(GRAFANA);

  it("writes one var- key for each value, $__all for All and key|op|value for a filter, with no constant", () => {
    const search = writeVariableLink("tab=x&var-team=old", variables, { env: ALL, service: ["api", "web"], team: "core", filters: [{ key: "region", op: "!=", value: "eu" }], route: "/r" });
    const params = new URLSearchParams(search);
    expect(params.get("tab")).toBe("x");
    expect(params.getAll("var-service")).toEqual(["api", "web"]);
    expect(params.get("var-env")).toBe(ALL);
    expect(params.get("var-filters")).toBe("region|!=|eu");
    expect(params.get("var-team")).toBe("old");
    expect(readVariableLink(variables, search)).toEqual({ env: ALL, service: ["api", "web"], filters: [{ key: "region", op: "!=", value: "eu" }], route: "/r" });
  });

  it("skips a value of the link that a query cannot take", () => {
    expect(readVariableLink(variables, "var-route=a%20b&var-env=%24__all&var-step=5m&var-step=1h&var-filters=x|%3C|y")).toEqual({ env: ALL, step: "5m", filters: [] });
  });

  it("reads the values that it writes (property)", () => {
    const safe = fc.stringMatching(/^[A-Za-z0-9_.:/@-]{1,10}$/);
    const filter = fc.record({ key: fc.stringMatching(/^[a-z_][a-z0-9_]{0,6}$/), op: fc.constantFrom("=", "!=", "=~", "!~" as const), value: safe }) as fc.Arbitrary<AdhocFilter>;
    const valueOf = (variable: DashboardVariable): fc.Arbitrary<VariableValue> => {
      if (variable.kind === "adhoc") return fc.array(filter, { maxLength: 4 });
      if (variable.multi) return fc.oneof(fc.constant([ALL]), fc.uniqueArray(safe, { minLength: 1, maxLength: 4 }));
      return variable.includeAll ? fc.oneof(fc.constant(ALL), safe) : safe;
    };
    const linked = variables.filter((variable) => variable.kind !== "constant");
    fc.assert(
      fc.property(fc.record(Object.fromEntries(linked.map((variable) => [variable.name, valueOf(variable)]))), (values) => {
        expect(readVariableLink(variables, writeVariableLink("", variables, values))).toEqual(values);
      }),
      { seed: seedOf("otel-sink-ui variables link"), numRuns: 200 },
    );
  });

  it("gives the first state from the link, and the values of each variable for a query", () => {
    const state = initialState(variables, readVariableLink(variables, "var-env=dev&var-team=x"));
    expect(state.values["env"]).toBe("dev");
    expect(state.values["team"]).toBe("core");
    expect(state.options["step"]).toEqual([AUTO, "1m", "5m", "1h"]);
    const values = fillValuesOf(variables, { ...state, values: { ...state.values, step: AUTO } }, RANGE);
    expect(values).toMatchObject({ env: "dev", step: "5m", team: "core", route: "/api", __range: "3600s" });
    expect(values).not.toHaveProperty("filters");
  });
});
