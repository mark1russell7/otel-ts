/**
 * The mount of the views into an element of any page. The page gives one query function. The views read all their
 * data through it, so they make no request of their own.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import type { NoteWrite } from "./chart-events.ts";
import { readLink, withLink, type PaneLink, type ViewLink } from "./link.ts";
import type { ProfileKindId } from "./profiles.ts";
import type { DerivedField } from "./correlations.ts";
import type { SavedView, SinkQuery, TabId, ThemeMode } from "./model.ts";
import type { LinkOptions } from "./data-links.ts";

/** The options of a mount */
export interface MountOptions {
  /** The function that answers each query of the views */
  readonly query: SinkQuery;
  /** The first theme. The default is dark. */
  readonly mode?: ThemeMode | undefined;
  /**
   * The first tab. The default is the metrics when `promql` is given. Else it is the traces when `traceql` is given or
   * `saved` is `traceql` or `shape`, else the logs.
   */
  readonly tab?: TabId | undefined;
  /** The trace that the traces view opens first, for a link to one trace */
  readonly trace?: string | undefined;
  /** The saved view that the traces view opens first. With `traceql` or `shape` and no `tab`, the page opens the traces. */
  readonly saved?: SavedView | undefined;
  /** The span of that trace whose details are open first */
  readonly span?: string | undefined;
  /** The clock of the time ranges. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** The LogQL query that the logs view runs first. When it is given, the logs view opens in its LogQL mode. */
  readonly logql?: string | undefined;
  /** The PromQL query that the metrics view runs first. When it is given and `tab` is not, the page opens the metrics. */
  readonly promql?: string | undefined;
  /** The TraceQL query that the traces view runs first. When it is given, the traces view opens the saved view "TraceQL", unless `saved` names another one. */
  readonly traceql?: string | undefined;
  /** The kind of profile that the profiles view opens first: `cpu`, `alloc` or `inuse`. When it is given and no other option selects a tab, the page opens the profiles. The default is the CPU. */
  readonly profile?: ProfileKindId | undefined;
  /** The span whose samples the flame graph of the profiles view has first: 16 hexadecimal digits. When it is given and no other option selects a tab, the page opens the profiles. The default is all the samples of the time range. */
  readonly flameSpan?: string | undefined;
  /** The first service filter. The default is all services. */
  readonly service?: string | undefined;
  /** The id of the first time range preset: `5m`, `15m`, `30m`, `1h`, `3h`, `6h`, `12h`, `24h`, `2d`, `7d` or `30d`. Or the id of a calendar range: `today`, `yesterday`, `day-before`, `week` or `last-week`. The default is `1h`. */
  readonly range?: string | undefined;
  /** The id of the first auto refresh interval: `off`, or from `5s` to `1d` (see `REFRESH_INTERVALS`). The default is `off`. */
  readonly refresh?: string | undefined;
  /** The first time zone: `browser`, `utc` or an IANA name such as `Europe/Berlin`. The default is `browser`. */
  readonly zone?: string | undefined;
  /** The start of the first absolute range, in milliseconds since the epoch. With `to`, it takes the place of `range`. */
  readonly from?: number | undefined;
  /** The end of the first absolute range, in milliseconds since the epoch */
  readonly to?: number | undefined;
  /**
   * The right pane of a split view: its tab, service, queries and open trace. The other options are the left pane,
   * and the two panes share `range`. A page narrower than 800 px shows only the left pane.
   */
  readonly split?: PaneLink | undefined;
  /**
   * When it is true, the URL of the page is the shareable link of the view. The views open the view of the link in the
   * URL, before the other options. After each change of the view, they write it into the URL with `history.replaceState`.
   * They keep the other keys of the URL. The default is false: the views do not read or change the URL.
   */
  readonly link?: boolean | undefined;
  /** This function gets the view as a link: first, and then after each change of the view. */
  readonly onLink?: ((link: ViewLink) => void) | undefined;
  /**
   * The links of the views: data links on the values of the details, panel links of each view and page links in the
   * header. Each link is a template, and an internal link opens a view of the page with the same time range.
   */
  readonly links?: LinkOptions | undefined;
  /** The variables of the link templates, for example `{ env: "prod" }`. The page adds `service` and `tab`, and they win. */
  readonly variables?: Readonly<Record<string, string>> | undefined;
  /**
   * The derived fields of the log records: each one turns a match of a regular expression in a body into a link to a
   * trace or to an outside address. The default finds a trace id after `trace_id=` or `traceId:` in a body. An empty
   * list turns them off.
   */
  readonly derivedFields?: readonly DerivedField[] | undefined;
  /**
   * The function that sends a change of a note on a chart, in the shape of the annotations API of Grafana. For a sink
   * on this computer, give `fetchNoteWrite("<sink>")`. Without it, the charts show the notes, and a person cannot change them.
   */
  readonly writeNote?: NoteWrite | undefined;
  /** The patterns of the event names that the charts show: a name, or a prefix with a last `*`. The default is each name. */
  readonly eventNames?: readonly string[] | undefined;
}

/** This function puts the link of the view into the URL of the page, and keeps its path, its other keys and its hash. */
const writeLink = (link: ViewLink): void => {
  const { pathname, search, hash } = globalThis.location;
  const next = withLink(search, link);
  if (next !== search) globalThis.history.replaceState(globalThis.history.state, "", `${pathname}${next}${hash}`);
};

/** This function renders the views into `element` and gives the function that removes them. */
export const mount = (element: Element, options: MountOptions): (() => void) => {
  const fromLink = options.link === true ? readLink(globalThis.location.search) : undefined;
  // A preset of the link takes the place of an absolute range of the options.
  const first: MountOptions = fromLink === undefined ? options : { ...options, ...(fromLink.range === undefined ? {} : { from: undefined, to: undefined }), ...fromLink };
  const onLink =
    options.link === true
      ? (link: ViewLink): void => {
          writeLink(link);
          options.onLink?.(link);
        }
      : options.onLink;
  const root = createRoot(element);
  root.render(
    <StrictMode>
      <App
        query={first.query}
        mode={first.mode}
        tab={first.tab}
        trace={first.trace}
        saved={first.saved}
        span={first.span}
        now={first.now}
        logql={first.logql}
        promql={first.promql}
        traceql={first.traceql}
        profile={first.profile}
        flameSpan={first.flameSpan}
        service={first.service}
        range={first.range}
        refresh={first.refresh}
        zone={first.zone}
        from={first.from}
        to={first.to}
        split={first.split}
        onLink={onLink}
        links={first.links}
        variables={first.variables}
        derivedFields={first.derivedFields}
        writeNote={first.writeNote}
        eventNames={first.eventNames}
      />
    </StrictMode>,
  );
  return () => root.unmount();
};

export type { SinkParams, SinkQuery, SinkRoute, TabId, ThemeMode } from "./model.ts";
export type { PaneLink, ViewLink } from "./link.ts";
export type { DataLink, ExploreTemplate, LinkOptions, LinkTemplate, PanelLink } from "./data-links.ts";
export type { DerivedField } from "./correlations.ts";
export { fetchNoteWrite, type NoteRequest, type NoteWrite } from "./chart-events.ts";
