/**
 * The parts of the details of a span, a log record and a metric point. They are a list of keys and values, the context
 * keys and the other attributes, the resource with a fold, a value with its filter buttons, and the target of a link to
 * a trace. The details of a log record are here too, because the logs view and the trace view show them.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { IconButton } from "@grafana/ui";
import { useState, type ReactNode } from "react";
import { attributeLabel, filterValue, resourceLabel, type LabelFilter } from "./log-filter.ts";
import { recordEntries, RESOURCE_FOLD, resourceEntries, scopeText, severityName, type LogRow, type Resource } from "./model.ts";
import { colorsOf, timeText } from "./shared.ts";
import type { LinkTarget } from "./traces.ts";

/** One key and its value. The value can be an element, for example a button that opens a trace. */
export type Pair = readonly [string, ReactNode];

interface PairsProps {
  readonly pairs: readonly Pair[];
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly label?: string | undefined;
}

/** A list of keys and values. A narrow screen puts each key over its value, so a long key is not cut in a word. */
export const Pairs = ({ pairs, theme, narrow, label }: PairsProps): ReactNode => {
  const c = colorsOf(theme);
  return (
    <dl aria-label={label} style={{ display: "grid", gridTemplateColumns: narrow ? "minmax(0, 1fr)" : "minmax(0, 35%) minmax(0, 1fr)", gap: narrow ? "0 8px" : "2px 8px", margin: 0 }}>
      {pairs.map(([k, v], i) => (
        <div key={`${k}-${i}`} style={{ display: "contents" }}>
          <dt style={{ color: c.muted, overflowWrap: "break-word", paddingTop: narrow ? 4 : 0 }}>{k}</dt>
          <dd style={{ margin: 0, fontFamily: theme.typography.fontFamilyMonospace, overflowWrap: "anywhere" }}>{v}</dd>
        </div>
      ))}
    </dl>
  );
};

/** The heading of a part of the details */
export const DetailHeading = ({ children, theme }: { readonly children: ReactNode; readonly theme: GrafanaTheme2 }): ReactNode => (
  <h4 style={{ margin: "4px 0 0", fontSize: theme.typography.bodySmall.fontSize, fontWeight: theme.typography.fontWeightMedium }}>{children}</h4>
);

interface ResourceProps {
  readonly resource: Resource | null;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  /** This function gives the element of the value of a key, for example with its filter buttons. The default is the text. */
  readonly renderValue?: ((key: string, text: string) => ReactNode) | undefined;
}

/**
 * The resource of a record: the keys that tell which process made it first, then the others. It shows
 * `RESOURCE_FOLD` keys and a button for the others. A record with no resource shows nothing.
 */
export const ResourceBlock = ({ resource, theme, narrow, renderValue }: ResourceProps): ReactNode => {
  const [all, setAll] = useState(false);
  const entries: readonly Pair[] = resourceEntries(resource).map(([key, text]) => [key, renderValue === undefined ? text : renderValue(key, text)]);
  if (entries.length === 0) return null;
  const hidden = entries.length - RESOURCE_FOLD;
  const shown = all || hidden <= 0 ? entries : entries.slice(0, RESOURCE_FOLD);
  return (
    <section data-testid="resource" style={{ display: "grid", gap: 4 }}>
      <DetailHeading theme={theme}>Resource</DetailHeading>
      <Pairs pairs={shown} theme={theme} narrow={narrow} label="Resource" />
      {hidden > 0 ? (
        <span>
          <LinkButton theme={theme} onClick={() => setAll(!all)} expanded={all}>
            {all ? "Show fewer" : `Show ${hidden} more`}
          </LinkButton>
        </span>
      ) : null}
    </section>
  );
};

interface RecordProps extends ResourceProps {
  readonly attributes: Readonly<Record<string, unknown>>;
  /** This function gives the element of the value of an attribute, for example with its filter buttons. The default is the text. */
  readonly renderAttribute?: ((key: string, text: string) => ReactNode) | undefined;
}

/**
 * The parts that each record has after its own facts: its context keys, its other attributes and its resource. A span, a
 * log record and a metric point show them with this one component. An empty part does not show.
 */
export const RecordBlocks = ({ attributes, resource, theme, narrow, renderValue, renderAttribute }: RecordProps): ReactNode => {
  const entries = recordEntries(attributes);
  const shown = (pairs: readonly (readonly [string, string])[]): readonly Pair[] =>
    renderAttribute === undefined ? pairs : pairs.map(([key, text]): Pair => [key, renderAttribute(key, text)]);
  const context = shown(entries.context);
  const others = shown(entries.others);
  return (
    <>
      {context.length === 0 ? null : (
        <section data-testid="context" style={{ display: "grid", gap: 4 }}>
          <DetailHeading theme={theme}>Context</DetailHeading>
          <Pairs pairs={context} theme={theme} narrow={narrow} label="Context" />
        </section>
      )}
      {others.length === 0 ? null : (
        <section data-testid="attributes" style={{ display: "grid", gap: 4 }}>
          <DetailHeading theme={theme}>Attributes</DetailHeading>
          <Pairs pairs={others} theme={theme} narrow={narrow} label="Attributes" />
        </section>
      )}
      <ResourceBlock resource={resource} theme={theme} narrow={narrow} renderValue={renderValue} />
    </>
  );
};

interface LogDetailsProps {
  readonly row: LogRow;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  /** This function opens the trace of the record. With no function, the ids are plain text: their trace is open. */
  readonly onTrace?: ((traceId: string, spanId?: string) => void) | undefined;
  /**
   * This function adds a label filter to the query of the logs view. With it, the service, each attribute that a sink
   * reads as a label and the service of the resource have the buttons "filter for" and "filter out".
   */
  readonly onFilter?: ((filter: LabelFilter) => void) | undefined;
}

/**
 * The details of one log record: its time, its service and level, its trace id and span id (each opens the trace), its
 * scope, its context keys, its attributes and its resource. A record from a sink before 0.4.10 has no resource and no
 * scope.
 */
export const LogDetails = ({ row, theme, narrow, onTrace, onFilter }: LogDetailsProps): ReactNode => {
  const { traceId, spanId } = row;
  const keys = Object.keys(row.attributes);
  /** The value of a key with its filter buttons, when a label reads it. Else the text of the value. */
  const filtered = (name: string, text: string, label: string | undefined, value: string | undefined): ReactNode =>
    onFilter === undefined || label === undefined || value === undefined ? text : <FilterValue text={text} name={name} filter={{ label, value }} onFilter={onFilter} />;
  const pairs: Pair[] = [
    ["Time", timeText(row.timeMs)],
    ["Service", filtered("service", row.service, "service", row.service)],
    ["Severity", row.severity === null ? severityName(null) : `${severityName(row.severity)} (${row.severity})`],
    [
      "Trace id",
      traceId === null || onTrace === undefined ? (
        (traceId ?? "none")
      ) : (
        <LinkButton theme={theme} onClick={() => onTrace(traceId)} title={`Open trace ${traceId}`}>
          {traceId}
        </LinkButton>
      ),
    ],
    [
      "Span id",
      spanId === null || traceId === null || onTrace === undefined ? (
        (spanId ?? "none")
      ) : (
        <LinkButton theme={theme} onClick={() => onTrace(traceId, spanId)} title={`Open span ${spanId} of trace ${traceId}`}>
          {spanId}
        </LinkButton>
      ),
    ],
    ...(row.scope === null ? [] : [["Scope", scopeText(row.scope)] as const]),
  ];
  return (
    <div data-testid="log-details" style={{ gridColumn: "1 / -1", display: "grid", gap: 8, padding: "4px 0 8px", minWidth: 0 }}>
      <Pairs pairs={pairs} theme={theme} narrow={narrow} label="Details of the record" />
      <RecordBlocks
        attributes={row.attributes}
        resource={row.resource}
        theme={theme}
        narrow={narrow}
        renderAttribute={(key, text) => filtered(key, text, attributeLabel(key, keys), filterValue(row.attributes[key]))}
        renderValue={(key, text) => filtered(key, text, resourceLabel(key), text)}
      />
    </div>
  );
};

interface SpanLogsProps {
  readonly logs: readonly LogRow[];
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
}

/** The log records of a span. Each body is a button that opens the full record. */
export const SpanLogs = ({ logs, theme, narrow }: SpanLogsProps): ReactNode => (
  <ol aria-label="Log records of the span" style={{ listStyle: "none", margin: 0, padding: 0 }}>
    {logs.map((log, i) => (
      <SpanLog key={`${log.timeMs}-${i}`} log={log} theme={theme} narrow={narrow} />
    ))}
  </ol>
);

const SpanLog = ({ log, theme, narrow }: { readonly log: LogRow; readonly theme: GrafanaTheme2; readonly narrow: boolean }): ReactNode => {
  const [open, setOpen] = useState(false);
  return (
    <li data-span-log="" style={{ padding: "2px 8px" }}>
      <RecordButton open={open} onToggle={() => setOpen(!open)} theme={theme}>
        <span style={{ color: colorsOf(theme).muted }}>{timeText(log.timeMs)}</span>
        <span>{severityName(log.severity)}</span>
        <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>{log.body === "" ? "(no body)" : log.body}</span>
      </RecordButton>
      {open ? <LogDetails row={log} theme={theme} narrow={narrow} /> : null}
    </li>
  );
};

interface RecordButtonProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly theme: GrafanaTheme2;
  readonly children: ReactNode;
}

/** The line of a record in a list: a button over its full width that shows and hides the details of the record */
export const RecordButton = ({ open, onToggle, theme, children }: RecordButtonProps): ReactNode => (
  <button
    type="button"
    aria-expanded={open}
    title={open ? "Hide the details of the record" : "Show the details of the record"}
    onClick={onToggle}
    style={{ display: "flex", flexWrap: "wrap", gap: "0 8px", width: "100%", padding: 0, border: 0, background: "none", cursor: "pointer", textAlign: "left", fontFamily: theme.typography.fontFamilyMonospace }}
  >
    {children}
  </button>
);

interface FilterValueProps {
  /** The text of the value */
  readonly text: ReactNode;
  /** The key of the value, for the labels of a screen reader */
  readonly name: string;
  /** The label and the value of the filters. The operator comes from the button. */
  readonly filter: Omit<LabelFilter, "op">;
  readonly onFilter: (filter: LabelFilter) => void;
}

/**
 * A value with two buttons: "filter for" adds the filter `label="value"` to the query, and "filter out" adds the
 * filter `label!="value"`.
 */
export const FilterValue = ({ text, name, filter, onFilter }: FilterValueProps): ReactNode => (
  <span data-filter-value="" style={{ display: "flex", alignItems: "flex-start", gap: 4 }}>
    <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{text}</span>
    <IconButton
      name="search-plus"
      size="sm"
      aria-label={`Filter for ${name} = ${filter.value}`}
      title="Filter for value"
      data-filter-op="="
      onClick={() => onFilter({ ...filter, op: "=" })}
    />
    <IconButton
      name="search-minus"
      size="sm"
      aria-label={`Filter out ${name} = ${filter.value}`}
      title="Filter out value"
      data-filter-op="!="
      onClick={() => onFilter({ ...filter, op: "!=" })}
    />
  </span>
);

interface LinkButtonProps {
  readonly theme: GrafanaTheme2;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly title?: string | undefined;
  readonly expanded?: boolean | undefined;
}

interface LinkToProps {
  readonly target: LinkTarget;
  readonly theme: GrafanaTheme2;
  readonly onOpen: () => void;
  /** The full text of the target, for the title and the label of a screen reader */
  readonly title: string;
  readonly children: ReactNode;
}

/**
 * The target of a link: a button that opens it, when the open trace or the store has it. Else the target is plain text,
 * so the view has no dead link.
 */
export const LinkTo = ({ target, theme, onOpen, title, children }: LinkToProps): ReactNode =>
  target === "span" || target === "trace" ? (
    <LinkButton theme={theme} onClick={onOpen} title={title}>
      {children}
    </LinkButton>
  ) : (
    <span title={target === "missing" ? `${title}: the store does not have it` : title} data-link-target={target}>
      {children}
    </span>
  );

/** A button that looks like a link of the text: it opens a trace or a span, or shows more of a list */
export const LinkButton = ({ theme, onClick, children, title, expanded }: LinkButtonProps): ReactNode => (
  <button
    type="button"
    onClick={onClick}
    title={title}
    aria-expanded={expanded}
    style={{
      padding: 0,
      border: 0,
      background: "none",
      cursor: "pointer",
      textAlign: "left",
      // The color of the button wins over the inherited text color of the views.
      color: colorsOf(theme).link,
      textDecoration: "underline",
      fontFamily: "inherit",
      fontSize: "inherit",
      overflowWrap: "anywhere",
    }}
  >
    {children}
  </button>
);
