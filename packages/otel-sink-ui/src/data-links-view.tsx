/**
 * The parts of the links in the views: the context of the links of the page, the links of a value in the details, and
 * a bar of links in the header of the page or of a view.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { createContext, useContext, type Context, type MouseEvent, type ReactNode } from "react";
import { dataLinksOf, resolveLink, type LinkOptions, type LinkScope, type LinkTemplate, type ResolvedLink } from "./data-links.ts";
import type { ViewLink } from "./link.ts";
import { colorsOf } from "./shared.ts";

/** The links of the page, the values that fill them and the function that opens an internal link */
export interface PageLinks {
  readonly options: LinkOptions | undefined;
  /** The time range, the preset and the variables of the page */
  readonly scope: Pick<LinkScope, "range" | "preset" | "variables">;
  /** The search part of the URL of the page now. An internal link puts its view into it. */
  readonly search: string;
  /** This function opens the view of an internal link in the page. */
  readonly open: (view: ViewLink) => void;
}

/** The context of the links. With no provider, the details show no data links. */
export const LinksContext: Context<PageLinks | undefined> = createContext<PageLinks | undefined>(undefined);

/** This function tells if a click opens the link in the page: a main click with no key that opens a new tab or window. */
const inPage = (event: MouseEvent): boolean => event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;

interface AnchorProps {
  readonly link: ResolvedLink;
  readonly theme: GrafanaTheme2;
  readonly open: (view: ViewLink) => void;
}

/** One link. An internal link opens its view in the page, and its URL opens the view in another tab. */
const LinkAnchor = ({ link, theme, open }: AnchorProps): ReactNode => {
  const { view } = link;
  return (
    <a
      href={link.href}
      data-link={view === undefined ? "external" : "internal"}
      target={link.newTab ? "_blank" : undefined}
      rel={link.newTab ? "noopener noreferrer" : undefined}
      onClick={
        view === undefined
          ? undefined
          : (event) => {
              if (!inPage(event)) return;
              event.preventDefault();
              open(view);
            }
      }
      style={{ color: colorsOf(theme).link, textDecoration: "underline", overflowWrap: "anywhere" }}
    >
      {link.title}
    </a>
  );
};

interface WithLinksProps {
  /** The name of the field, for example `service` or `http.route` */
  readonly field: string;
  /** The text of the value */
  readonly value: string;
  /** The fields of the row of the value, by name */
  readonly row: Readonly<Record<string, string>>;
  readonly theme: GrafanaTheme2;
  /** The element of the value */
  readonly children: ReactNode;
}

/**
 * A value with its data links under it: one link for each data link of its field. A value with no data link, or with
 * no provider of the links, is the value alone.
 */
export const WithLinks = ({ field, value, row, theme, children }: WithLinksProps): ReactNode => {
  const page = useContext(LinksContext);
  const scope: LinkScope | undefined = page === undefined ? undefined : { ...page.scope, field, value, row };
  const links =
    page === undefined || scope === undefined
      ? []
      : dataLinksOf(page.options, field)
          .map((link) => resolveLink(link, scope, page.search))
          .filter((link) => link !== undefined);
  if (page === undefined || links.length === 0) return <>{children}</>;
  return (
    <span style={{ display: "grid", gap: 2 }}>
      <span>{children}</span>
      <span data-value-links={field} style={{ display: "flex", flexWrap: "wrap", gap: "0 8px", fontFamily: theme.typography.fontFamily, fontSize: theme.typography.bodySmall.fontSize }}>
        {links.map((link, i) => (
          <LinkAnchor key={`${link.href}-${i}`} link={link} theme={theme} open={page.open} />
        ))}
      </span>
    </span>
  );
};

interface LinkBarProps {
  readonly links: readonly LinkTemplate[];
  /** The label of the bar for a screen reader */
  readonly label: string;
  readonly theme: GrafanaTheme2;
}

/** A bar of links: the page links in the header of the page, or the panel links of a view. No link gives no bar. */
export const LinkBar = ({ links, label, theme }: LinkBarProps): ReactNode => {
  const page = useContext(LinksContext);
  if (page === undefined) return null;
  const resolved = links.map((link) => resolveLink(link, page.scope, page.search)).filter((link) => link !== undefined);
  if (resolved.length === 0) return null;
  return (
    <nav aria-label={label} style={{ display: "flex", flexWrap: "wrap", gap: "4px 12px", alignItems: "center", fontSize: theme.typography.bodySmall.fontSize }}>
      {resolved.map((link, i) => (
        <LinkAnchor key={`${link.href}-${i}`} link={link} theme={theme} open={page.open} />
      ))}
    </nav>
  );
};
