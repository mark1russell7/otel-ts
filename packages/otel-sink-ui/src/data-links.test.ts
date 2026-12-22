import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DATA_LINKS,
  dataLinksOf,
  exploreView,
  logFields,
  linkText,
  panelLinksOf,
  resolveLink,
  safeUrl,
  spanFields,
  urlWithKeys,
  type LinkOptions,
  type LinkScope,
} from "./data-links.ts";
import { readLink } from "./link.ts";

const FROM = Date.UTC(2026, 11, 5, 14, 0, 0);
const TO = Date.UTC(2026, 11, 5, 15, 0, 0);
const TRACE = "5eed00005eed00005eed00005eed0000";
const SPAN = "00000000abc00001";

/** The scope of a value in the details of a log record, in the preset range of one hour */
const scope: LinkScope = {
  range: { fromMs: FROM, toMs: TO },
  preset: "1h",
  variables: { service: "checkout", tab: "logs", env: "prod & test" },
  field: "pr",
  value: "42",
  row: { trace_id: TRACE, span_id: SPAN, "http.route": "/cart/{id}" },
};

/** Any text with each sign of a URL and of a template */
const anyText = fc.string({ unit: fc.oneof(fc.constantFrom(..."&=?#%+ {}$:/\"'"), fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 })) });

describe("the templates of the links", () => {
  it("fills the value, the field, the row, the time range and the variables", () => {
    expect(linkText("${__field.name}=${__value.raw} ${__value.text} ${__data.fields.trace_id} ${__data.fields.http.route}", scope, "raw")).toBe(
      `pr=42 42 ${TRACE} /cart/{id}`,
    );
    expect(linkText("${service} ${tab} ${env}", scope, "raw")).toBe("checkout logs prod & test");
    expect(linkText("${__from} ${__to} ${__from:date} ${__to:date:iso} ${__from:date:seconds}", scope, "raw")).toBe(
      `${FROM} ${TO} 2026-12-05T14:00:00.000Z 2026-12-05T15:00:00.000Z ${FROM / 1000}`,
    );
    expect(linkText("https://h/d?${__url_time_range}&var-env=${env}", scope, "url")).toBe(`https://h/d?from=${FROM}&to=${TO}&var-env=prod%20%26%20test`);
  });

  it("encodes a value in a URL, unless the format is raw", () => {
    expect(linkText("/r/${__data.fields.http.route}", scope, "url")).toBe("/r/%2Fcart%2F%7Bid%7D");
    expect(linkText("/r/${__data.fields.http.route:raw}", scope, "url")).toBe("/r//cart/{id}");
    expect(linkText("${env:percentencode}", scope, "raw")).toBe("prod%20%26%20test");
  });

  it("keeps the text of an unknown name, an unknown format and a name with no value", () => {
    const text = "${nope} ${env:csv} ${__data.fields.nope} ${__url_time_range:raw} ${__from:date:week} $env {env}";
    expect(linkText(text, scope, "url")).toBe(text);
    expect(linkText("${__value.raw}", { range: scope.range, variables: {} }, "raw")).toBe("${__value.raw}");
    // A name of the prototype of an object is not a variable.
    expect(linkText("${constructor} ${toString}", scope, "raw")).toBe("${constructor} ${toString}");
  });

  it("fills a link of one value with no time range and no variables", () => {
    expect(safeUrl(linkText("https://shop.test/orders/${__value.raw}", { value: "a b/7" }, "url"))).toBe("https://shop.test/orders/a%20b%2F7");
    // A name with no value in the scope stays as text.
    expect(linkText("${__from} ${__url_time_range} ${env} ${__value.raw}", { value: "x" }, "raw")).toBe("${__from} ${__url_time_range} ${env} x");
    expect(safeUrl(linkText("${__value.raw}", { value: "javascript:alert(1)" }, "raw"))).toBeUndefined();
  });

  it("writes each value once and as it is, in the mode raw", () => {
    fc.assert(
      fc.property(anyText, anyText, (prefix, value) => {
        const filled = linkText(`${prefix.replaceAll("$", "")}\${__value.raw}`, { ...scope, value }, "raw");
        expect(filled).toBe(`${prefix.replaceAll("$", "")}${value}`);
      }),
      { seed: seedOf("otel-sink-ui: a raw fill writes the value as it is"), numRuns: 300 },
    );
  });

  it("gives a URL that reads the value back, in the mode url", () => {
    fc.assert(
      fc.property(anyText, (value) => {
        const href = linkText("https://example.test/find?q=${__value.raw}", { ...scope, value }, "url");
        expect(new URL(href).searchParams.get("q")).toBe(value);
      }),
      { seed: seedOf("otel-sink-ui: a URL fill reads the value back"), numRuns: 300 },
    );
  });
});

describe("the safe URLs", () => {
  it("keeps http, https, mailto and relative URLs", () => {
    for (const url of ["https://github.com/o/r/pull/42", "http://h/", "mailto:ops@example.test", "/d/api?x=1", "?tab=logs", "#top", "page.html"]) expect(safeUrl(url)).toBe(url);
    expect(safeUrl("  https://h/")).toBe("https://h/");
    // An absolute URL is written as `URL.href`, as the sink writes it.
    expect(safeUrl("HTTP://H")).toBe("http://h/");
  });

  it("refuses the other schemes, also with the tricks of a browser", () => {
    for (const url of ["javascript:alert(1)", " JavaScript:alert(1)", "java\tscript:alert(1)", "\u0001javascript:x", "data:text/html,<b>", "vbscript:x", "", "\n"]) {
      expect(safeUrl(url)).toBeUndefined();
    }
  });

  /**
   * The inputs and the results of `safeUrl` of `@mark1russell7/otel-sink` (`annotations.ts`: `new URL`, the protocol
   * `http:` or `https:`, the result `URL.href`, and null for the rest). Each pair is the result of that function for that
   * input. A null is `undefined` here. The sink and this package must give one result for each absolute `http` or `https`
   * URL, and refuse the same other schemes.
   */
  const SINK_RESULTS: readonly (readonly [string, string | null])[] = [
    ["https://github.com/o/r/pull/42", "https://github.com/o/r/pull/42"],
    ["HTTP://h/", "http://h/"],
    ["HTTP://H", "http://h/"],
    ["https://a.example/x?y=1", "https://a.example/x?y=1"],
    ["  https://h/", "https://h/"],
    ["https://h/ ", "https://h/"],
    ["ht\ttp://h/x", "http://h/x"],
    ["https://", null],
    ["http:foo", "http://foo/"],
    ["https:///x", "https://x/"],
    ["https://a b/", null],
    ["https://exa mple.test/", null],
    ["https://h/${x}", "https://h/$%7Bx%7D"],
    ["https://h/a b", "https://h/a%20b"],
    ["https://h/%zz", "https://h/%zz"],
    ["http://127.0.0.1:8080/a/", "http://127.0.0.1:8080/a/"],
    ["https://u:p@h:8080/p#f", "https://u:p@h:8080/p#f"],
    ["https://h/?q=1&r=\u00e9", "https://h/?q=1&r=%C3%A9"],
    ["https://[::1]/", "https://[::1]/"],
    ["javascript:alert(1)", null],
    ["\tjavascript:x", null],
    ["\u0001javascript:x", null],
    ["data:text/html,x", null],
    ["ftp://h/", null],
    ["", null],
    ["\n", null],
  ];

  it("gives the same result as the safe URL of the sink for each absolute http or https URL and each other scheme", () => {
    for (const [input, sink] of SINK_RESULTS) expect(safeUrl(input), JSON.stringify(input)).toBe(sink ?? undefined);
  });

  it("differs from the sink only for a relative URL and a mailto URL, which the sink refuses and a link may use", () => {
    expect(safeUrl("mailto:a@b.test")).toBe("mailto:a@b.test");
    expect(safeUrl("/rel")).toBe("/rel");
  });

  it("gives no link for a value that makes an unsafe URL", () => {
    expect(resolveLink({ title: "x", url: "${__value.raw:raw}" }, { ...scope, value: "javascript:alert(1)" })).toBeUndefined();
    // With the default format, the value is encoded, so it cannot add a scheme.
    expect(resolveLink({ title: "x", url: "${__value.raw}" }, { ...scope, value: "javascript:alert(1)" })?.href).toBe("javascript%3Aalert(1)");
  });
});

describe("the links", () => {
  it("opens an external link with the value, in a new tab when it asks", () => {
    expect(resolveLink({ title: "PR #${__value.raw}", url: "https://github.com/o/r/pull/${__value.raw}", newTab: true }, scope)).toStrictEqual({
      title: "PR #42",
      href: "https://github.com/o/r/pull/42",
      newTab: true,
    });
  });

  it("adds the time range and the variables to an external link that keeps them", () => {
    const link = resolveLink({ title: "Board", url: "https://grafana.test/d/abc?orgId=1#panel", keepTime: true, keepVariables: true }, scope);
    expect(link?.href).toBe(`https://grafana.test/d/abc?orgId=1&from=${FROM}&to=${TO}&var-service=checkout&var-tab=logs&var-env=prod%20%26%20test#panel`);
    expect(urlWithKeys("https://h/", [["a", "1"]])).toBe("https://h/?a=1");
    expect(urlWithKeys("https://h/?", [["a", "1"]])).toBe("https://h/?a=1");
    expect(urlWithKeys("https://h/?x=1&", [["a", "1"]])).toBe("https://h/?x=1&a=1");
    expect(urlWithKeys("https://h/", [])).toBe("https://h/");
  });

  it("opens an internal link with the query of the value and the preset range of the page", () => {
    const link = resolveLink({ title: "Logs of the trace", explore: { tab: "logs", logql: '{trace_id="${__data.fields.trace_id}"}' } }, scope, "?mode=light&tab=traces");
    expect(link?.view).toStrictEqual({ tab: "logs", range: "1h", logql: `{trace_id="${TRACE}"}` });
    expect(link?.newTab).toBe(false);
    expect(link?.href).toBe("?mode=light&tab=logs&range=1h&logql=%7Btrace_id%3D%22" + TRACE + "%22%7D");
  });

  it("keeps an absolute range in an internal link", () => {
    const absolute: LinkScope = { ...scope, preset: undefined, range: { fromMs: FROM + 5, toMs: TO - 5 } };
    const link = resolveLink({ title: "Trace", explore: { tab: "traces", trace: "${__data.fields.trace_id}", span: "${__data.fields.span_id}" } }, absolute);
    expect(link?.view).toStrictEqual({ tab: "traces", from: FROM + 5, to: TO - 5, trace: TRACE, span: SPAN });
    expect(readLink(link?.href ?? "")).toStrictEqual(link?.view);
  });

  it("opens the profiles with the kind of profile of the link", () => {
    const link = resolveLink({ title: "Heap of the service", explore: { tab: "profiles", service: "${service}", profile: "alloc" } }, scope);
    expect(link?.view).toStrictEqual({ tab: "profiles", service: "checkout", range: "1h", profile: "alloc" });
    expect(readLink(link?.href ?? "")).toStrictEqual(link?.view);
  });

  it("drops a trace id that is not valid, and an empty text", () => {
    expect(exploreView({ tab: "traces", trace: "${__value.raw}", service: "${nothing:raw}x", logql: "${__value.raw}" }, { ...scope, value: "" })).toStrictEqual({
      tab: "traces",
      service: "${nothing:raw}x",
      range: "1h",
    });
  });

  it("gives each internal link the time range of the page", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4_000_000_000_000 }),
        fc.integer({ min: 1000, max: 400 * 86_400_000 }),
        fc.option(fc.constantFrom("15m", "1h", "6h", "24h", "7d"), { nil: undefined }),
        anyText,
        (fromMs, width, preset, value) => {
          const link = resolveLink({ title: "t", explore: { tab: "logs", service: "${__value.raw}" } }, { range: { fromMs, toMs: fromMs + width }, preset, variables: {}, value }, "?x=1");
          const view = readLink(link?.href ?? "");
          expect(view).toStrictEqual(link?.view);
          if (preset === undefined) expect([view.from, view.to]).toEqual([fromMs, fromMs + width]);
          else expect(view.range).toBe(preset);
          expect(view.service).toBe(value === "" ? undefined : value);
        },
      ),
      { seed: seedOf("otel-sink-ui: an internal link keeps the time range"), numRuns: 300 },
    );
  });

  it("gives no link with no target", () => {
    expect(resolveLink({ title: "nothing" }, scope)).toBeUndefined();
  });
});

describe("the links of a field and of a view", () => {
  const options: LinkOptions = {
    data: [
      { title: "PR", fields: ["pr"], url: "https://github.com/o/r/pull/${__value.raw}" },
      { title: "Search", fields: ["*"], url: "https://search.test/?q=${__value.raw}" },
    ],
    panels: [
      { title: "Runbook", panel: "logs", url: "https://runbook.test/logs" },
      { title: "Board", panel: "metrics", url: "https://grafana.test/d/abc" },
    ],
  };

  it("gives the links of the field, then the default links", () => {
    expect(dataLinksOf(options, "pr").map((l) => l.title)).toEqual(["PR", "Search"]);
    expect(dataLinksOf(options, "service").map((l) => l.title)).toEqual(["Search", ...DEFAULT_DATA_LINKS.map((l) => l.title)]);
    expect(dataLinksOf({ ...options, defaults: false }, "service").map((l) => l.title)).toEqual(["Search"]);
    expect(dataLinksOf(undefined, "service.name")).toEqual(DEFAULT_DATA_LINKS);
    expect(dataLinksOf(undefined, "http.route")).toEqual([]);
  });

  it("opens the traces and the logs of a service with the default links", () => {
    const views = DEFAULT_DATA_LINKS.map((l) => resolveLink(l, { ...scope, field: "service", value: "api" })?.view);
    expect(views).toStrictEqual([
      { tab: "traces", service: "api", range: "1h" },
      { tab: "logs", service: "api", range: "1h" },
    ]);
  });

  it("gives the panel links of one view", () => {
    expect(panelLinksOf(options, "logs").map((l) => l.title)).toEqual(["Runbook"]);
    expect(panelLinksOf(options, "traces")).toEqual([]);
    expect(panelLinksOf(undefined, "logs")).toEqual([]);
  });
});

describe("the fields of a row", () => {
  it("gives the fields of a log record, then its attributes, then its resource", () => {
    const fields = logFields({
      timeMs: FROM,
      service: "api",
      severity: 17,
      body: "failed",
      traceId: TRACE,
      spanId: null,
      attributes: { "http.route": "/cart", service: "not this one", n: 3 },
      resource: { "service.name": "api", "http.route": "not this one" },
      scope: null,
    });
    expect(fields).toStrictEqual({ time: String(FROM), service: "api", severity: "17", body: "failed", trace_id: TRACE, "http.route": "/cart", n: "3", "service.name": "api" });
  });

  it("gives the fields of a span", () => {
    const fields = spanFields({ traceId: TRACE, spanId: SPAN, parentId: null, service: "api", name: "GET /", startMs: FROM, durationMs: 12, attributes: { pr: 42 }, resource: null });
    expect(fields).toStrictEqual({ trace_id: TRACE, span_id: SPAN, service: "api", name: "GET /", start: String(FROM), duration: "12", pr: "42" });
    expect(linkText("${__data.fields.pr}", { ...scope, row: fields }, "raw")).toBe("42");
  });
});
