/**
 * The links of the views: data links on the values of the fields, panel links of a view and page links in the header.
 * Each link is a template. Its variables are the value, the field, the row, the time range, the service filter, the
 * tab and the variables of the page. A link opens a URL, or another view of the page with a query (an internal link).
 * An internal link keeps the time range. It has no React and no browser API, so the tests run it in Node.js.
 */
import { linkSearch, readLink, withLink, type ViewLink } from "./link.ts";
import { attributeEntries, RANGE_PRESETS, resourceEntries, type LogRow, type SavedView, type TabId, type TimeRange } from "./model.ts";
import type { ProfileKindId } from "./profiles.ts";
import type { SpanRow } from "./traces.ts";

/** The view of the page that an internal link opens. Each text is a template, for example `{trace_id="${__value.raw}"}`. */
export interface ExploreTemplate {
  /** The tab that the link opens */
  readonly tab: TabId;
  /** The service filter. An absent service gives all services. */
  readonly service?: string | undefined;
  /** The LogQL query of the logs view */
  readonly logql?: string | undefined;
  /** The PromQL query of the metrics view */
  readonly promql?: string | undefined;
  /** The TraceQL query of the traces view */
  readonly traceql?: string | undefined;
  /** The saved view of the traces view */
  readonly saved?: SavedView | undefined;
  /** The trace that the traces view opens: 32 hexadecimal digits after the fill */
  readonly trace?: string | undefined;
  /** The span of that trace whose details open: 16 hexadecimal digits after the fill */
  readonly span?: string | undefined;
  /** The kind of profile of the profiles view. It is not a template. The default is the CPU. */
  readonly profile?: ProfileKindId | undefined;
}

/** A link of the page. It has a `url`, or an `explore` view, or both. With both, the internal link wins. */
export interface LinkTemplate {
  /** The text of the link. It is a template too, for example `Trace ${__value.raw}`. */
  readonly title: string;
  /** The template of the URL of an external link, for example `https://github.com/o/r/pull/${__value.raw}` */
  readonly url?: string | undefined;
  /** The view of the page that an internal link opens, with the time range of the page */
  readonly explore?: ExploreTemplate | undefined;
  /** When it is true, an external link opens in a new tab. The default is false. */
  readonly newTab?: boolean | undefined;
  /** When it is true, the URL of an external link gets the keys `from` and `to` of the time range. The default is false. */
  readonly keepTime?: boolean | undefined;
  /** When it is true, the URL of an external link gets a key `var-<name>` for each variable. The default is false. */
  readonly keepVariables?: boolean | undefined;
}

/** A link on the values of some fields */
export interface DataLink extends LinkTemplate {
  /** The names of the fields, for example `service`, `trace_id` or `http.route`. The name `*` gives each field. */
  readonly fields: readonly string[];
}

/** A link in the header of one view */
export interface PanelLink extends LinkTemplate {
  /** The view of the link */
  readonly panel: TabId;
}

/** The links of the page */
export interface LinkOptions {
  /** The links on the values of the fields of the details of a log record or of a span */
  readonly data?: readonly DataLink[] | undefined;
  /** The links in the header of each view */
  readonly panels?: readonly PanelLink[] | undefined;
  /** The links in the header of the page: the dashboard links of Grafana */
  readonly page?: readonly LinkTemplate[] | undefined;
  /** When it is false, the page does not add `DEFAULT_DATA_LINKS`. The default is true. */
  readonly defaults?: boolean | undefined;
}

/**
 * The values that fill a template with `linkText`. Each value is optional: a template keeps the text of a name with no
 * value. A link of one value, for example a derived field of a log line, gives only `value`.
 */
export interface TemplateScope {
  /** The time range of `${__from}`, `${__to}` and `${__url_time_range}` */
  readonly range?: TimeRange | undefined;
  /** The variables, by name */
  readonly variables?: Readonly<Record<string, string>> | undefined;
  /** The name of the field of a data link */
  readonly field?: string | undefined;
  /** The text of the value of a data link */
  readonly value?: string | undefined;
  /** The fields of the row of the value, by name */
  readonly row?: Readonly<Record<string, string>> | undefined;
}

/** The values that fill the links of the page: a template scope with the time range and the variables of the page */
export interface LinkScope extends TemplateScope {
  /** The time range of the page */
  readonly range: TimeRange;
  /** The id of the range preset when the range is a preset, for example `6h`. An absolute range has none. */
  readonly preset?: string | undefined;
  /** The variables. The page puts the service filter in `service` and the tab in `tab`. */
  readonly variables: Readonly<Record<string, string>>;
}

/** A link with its templates filled */
export interface ResolvedLink {
  readonly title: string;
  /** The URL of the link. For an internal link, it is the search part of the URL of the page, with its `?`. */
  readonly href: string;
  readonly newTab: boolean;
  /** The view that an internal link opens. An external link has none. */
  readonly view?: ViewLink | undefined;
}

/**
 * The data links that the page adds when `defaults` is not false: the traces and the logs of a service, with the time
 * range of the page.
 */
export const DEFAULT_DATA_LINKS: readonly DataLink[] = [
  { title: "Traces of ${__value.raw}", fields: ["service", "service.name"], explore: { tab: "traces", service: "${__value.raw}" } },
  { title: "Logs of ${__value.raw}", fields: ["service", "service.name"], explore: { tab: "logs", service: "${__value.raw}" } },
];

/** How a template writes a value with no format: as it is, or percent-encoded for a URL */
export type FillMode = "raw" | "url";

/** The names and formats of the variables of a template: `${name}` or `${name:format}` */
const VARIABLE = /\$\{([A-Za-z_][\w.-]*)(?::([a-z]+(?::[a-z]+)?))?\}/g;

/** This function gives the text of a time in a date format: `date` and `date:iso` give ISO 8601, `date:seconds` gives seconds. */
const dateText = (ms: number, format: string): string | undefined => {
  if (format === "date" || format === "date:iso") return new Date(ms).toISOString();
  if (format === "date:seconds") return String(Math.floor(ms / 1000));
  return undefined;
};

/** This function gives the value of a variable name, or undefined for an unknown name. */
const variableValue = (name: string, scope: TemplateScope): string | undefined => {
  if (name === "__value.raw" || name === "__value.text") return scope.value;
  if (name === "__field.name") return scope.field;
  if (name.startsWith("__data.fields.")) return scope.row?.[name.slice("__data.fields.".length)];
  const variables = scope.variables;
  return variables !== undefined && Object.hasOwn(variables, name) ? variables[name] : undefined;
};

/**
 * This function fills the variables of a template. The names are `__value.raw`, `__value.text`, `__field.name`,
 * `__data.fields.<name>`, `__from`, `__to`, `__url_time_range` and the names of `scope.variables`. The formats are
 * `raw`, `percentencode`, `date`, `date:iso` and `date:seconds`. A value with no format is raw in the mode `raw`, and
 * percent-encoded in the mode `url`. `__url_time_range` gives `from=<ms>&to=<ms>`, never encoded. The function keeps
 * the text of an unknown name, of an unknown format and of a name with no value, so a mistake shows in the link.
 * This function is the one filler of the templates of the views. Each link of a value uses it with `safeUrl`, for
 * example `safeUrl(linkText(url, { value }, "url"))`, and does not replace the names itself.
 */
export const linkText = (template: string, scope: TemplateScope, mode: FillMode): string =>
  template.replace(VARIABLE, (whole, name: string, format: string | undefined) => {
    const { range } = scope;
    if (name === "__url_time_range") return format === undefined && range !== undefined ? `from=${range.fromMs}&to=${range.toMs}` : whole;
    if (name === "__from" || name === "__to") {
      if (range === undefined) return whole;
      const ms = name === "__from" ? range.fromMs : range.toMs;
      if (format === undefined || format === "raw" || format === "percentencode") return String(ms);
      return dateText(ms, format) ?? whole;
    }
    const value = variableValue(name, scope);
    if (value === undefined) return whole;
    if (format === "raw") return value;
    if (format === "percentencode") return encodeURIComponent(value);
    if (format !== undefined) return whole;
    return mode === "url" ? encodeURIComponent(value) : value;
  });

/**
 * This function gives the URL of an external link when it is safe to open: a relative URL, a `mailto` URL, or a URL
 * with the scheme `http` or `https`. It gives undefined for another scheme, for example `javascript`. The browser
 * removes tabs and line breaks of a URL, and spaces and control characters at its start, so the check removes them too.
 * An absolute `http` or `https` URL follows the rule of `safeUrl` of `@mark1russell7/otel-sink`: the URL must parse,
 * and the result is `URL.href`. A relative URL and a `mailto` URL are the only extra cases of this function.
 */
export const safeUrl = (url: string): string | undefined => {
  // eslint-disable-next-line no-control-regex
  const clean = url.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "");
  if (clean === "") return undefined;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(clean)?.[1]?.toLowerCase();
  if (scheme === undefined || scheme === "mailto") return clean;
  if (scheme !== "http" && scheme !== "https") return undefined;
  try {
    const parsed = new URL(clean);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
};

/** This function adds keys to the query of a URL, before its fragment. Each key and value is percent-encoded. */
export const urlWithKeys = (url: string, keys: readonly (readonly [string, string])[]): string => {
  if (keys.length === 0) return url;
  const hashAt = url.indexOf("#");
  const base = hashAt === -1 ? url : url.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : url.slice(hashAt);
  const query = keys.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&");
  const join = !base.includes("?") ? "?" : base.endsWith("?") || base.endsWith("&") ? "" : "&";
  return `${base}${join}${query}${hash}`;
};

/** This function gives the time range of the page as a part of a link: the preset, or the absolute range. */
const rangeLink = (scope: LinkScope): Pick<ViewLink, "range" | "from" | "to"> =>
  scope.preset !== undefined && RANGE_PRESETS.some((p) => p.id === scope.preset)
    ? { range: scope.preset }
    : { from: scope.range.fromMs, to: scope.range.toMs };

/**
 * This function gives the view of an internal link: the tab, the service and the query texts of the template, filled
 * with no encoding, and the time range of the page. A text that is empty after the fill is not a part of the view.
 * The view keeps only the fields that `readLink` keeps: for example, a trace id that is not 32 hexadecimal digits.
 */
export const exploreView = (explore: ExploreTemplate, scope: LinkScope): ViewLink => {
  const fill = (text: string | undefined): string | undefined => {
    if (text === undefined) return undefined;
    const filled = linkText(text, scope, "raw");
    return filled === "" ? undefined : filled;
  };
  const fields: ViewLink = {
    tab: explore.tab,
    service: fill(explore.service),
    ...rangeLink(scope),
    saved: explore.saved,
    logql: fill(explore.logql),
    promql: fill(explore.promql),
    traceql: fill(explore.traceql),
    trace: fill(explore.trace),
    span: fill(explore.span),
    profile: explore.profile,
  };
  return readLink(linkSearch(fields));
};

/**
 * This function fills a link. An internal link gives its view, and the search part of the URL of the page with that
 * view (`search` is the search part of the URL of the page now). An external link gives its URL with the keys of
 * `keepTime` and `keepVariables`. It gives undefined for a link with no target, and for a URL that is not safe.
 */
export const resolveLink = (link: LinkTemplate, scope: LinkScope, search = ""): ResolvedLink | undefined => {
  const title = linkText(link.title, scope, "raw");
  if (link.explore !== undefined) {
    const view = exploreView(link.explore, scope);
    const next = withLink(search, view);
    return { title, href: next === "" ? "?" : next, newTab: false, view };
  }
  if (link.url === undefined) return undefined;
  const url = safeUrl(linkText(link.url, scope, "url"));
  if (url === undefined) return undefined;
  const keys: (readonly [string, string])[] = [];
  if (link.keepTime === true) keys.push(["from", String(scope.range.fromMs)], ["to", String(scope.range.toMs)]);
  if (link.keepVariables === true) for (const [name, value] of Object.entries(scope.variables)) keys.push([`var-${name}`, value]);
  return { title, href: urlWithKeys(url, keys), newTab: link.newTab === true };
};

/** This function gives the data links of a field: the links of the options, then `DEFAULT_DATA_LINKS` unless `defaults` is false. */
export const dataLinksOf = (options: LinkOptions | undefined, field: string): readonly DataLink[] =>
  [...(options?.data ?? []), ...(options?.defaults === false ? [] : DEFAULT_DATA_LINKS)].filter((link) => link.fields.includes("*") || link.fields.includes(field));

/** This function gives the panel links of a view. */
export const panelLinksOf = (options: LinkOptions | undefined, tab: TabId): readonly PanelLink[] => (options?.panels ?? []).filter((link) => link.panel === tab);

/** This function gives the fields of a row: the own fields first, then the attributes, then the resource keys that are not there yet. */
const rowOf = (own: Readonly<Record<string, string>>, row: Pick<LogRow, "attributes" | "resource">): Readonly<Record<string, string>> => {
  const fields: Record<string, string> = { ...own };
  for (const [key, text] of attributeEntries(row.attributes)) if (!Object.hasOwn(fields, key)) fields[key] = text;
  for (const [key, text] of resourceEntries(row.resource)) if (!Object.hasOwn(fields, key)) fields[key] = text;
  return fields;
};

/**
 * This function gives the fields of a log record for `${__data.fields.<name>}`: `time` (milliseconds), `service`,
 * `severity`, `body`, `trace_id` and `span_id` when the record has them, then the attributes, then the resource.
 */
export const logFields = (row: LogRow): Readonly<Record<string, string>> =>
  rowOf(
    {
      time: String(row.timeMs),
      service: row.service,
      ...(row.severity === null ? {} : { severity: String(row.severity) }),
      body: row.body,
      ...(row.traceId === null ? {} : { trace_id: row.traceId }),
      ...(row.spanId === null ? {} : { span_id: row.spanId }),
    },
    row,
  );

/**
 * This function gives the fields of a span for `${__data.fields.<name>}`: `trace_id`, `span_id`, `parent_id` when it
 * has one, `service`, `name`, `start` and `duration` (milliseconds), then the attributes, then the resource.
 */
export const spanFields = (span: Pick<SpanRow, "traceId" | "spanId" | "parentId" | "service" | "name" | "startMs" | "durationMs" | "attributes" | "resource">): Readonly<Record<string, string>> =>
  rowOf(
    {
      trace_id: span.traceId,
      span_id: span.spanId,
      ...(span.parentId === null ? {} : { parent_id: span.parentId }),
      service: span.service,
      name: span.name,
      start: String(span.startMs),
      duration: String(span.durationMs),
    },
    span,
  );
