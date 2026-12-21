/**
 * The parts of the details of a span and of a log record: a list of keys and values, the resource of a record with a
 * fold, a value with its filter buttons, and the target of a link to a trace.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { IconButton } from "@grafana/ui";
import { useState, type ReactNode } from "react";
import type { LabelFilter } from "./log-filter.ts";
import { RESOURCE_FOLD, resourceEntries, type Resource } from "./model.ts";
import { colorsOf } from "./shared.ts";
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

/** A row of buttons that open the other signals of a record or a span */
export const RelatedButtons = ({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode => (
  <div role="group" aria-label={label} data-testid="related" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
    {children}
  </div>
);
