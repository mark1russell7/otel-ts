// The stub of react-router-dom-v5-compat. @grafana/ui 13.3.2 takes only `Link` from that package, and the package pins
// react-router 6.30.6, which has the advisory GHSA-x8j4-g9rr-8j87. No 6.x release has the fix. The views of
// otel-sink-ui have no routes, so `Link` is a plain anchor. The override of pnpm-workspace.yaml puts this package in
// place of the real one under @grafana/ui, thus react-router 6 is not in the install or in the bundle. The gates and
// the end of the stub are in ../../router.test.ts.
import { createElement, forwardRef, type AnchorHTMLAttributes } from "react";

/** A path of react-router as an object. */
export interface Path {
  readonly pathname?: string;
  readonly search?: string;
  readonly hash?: string;
}

/** The target of a link: a path as text, or as an object. */
export type To = string | Path;

/** The props of `Link`: the props of an anchor, and `to` in place of `href`. */
export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  readonly to: To;
  readonly replace?: boolean;
  readonly state?: unknown;
  readonly reloadDocument?: boolean;
  readonly preventScrollReset?: boolean;
  readonly relative?: "route" | "path";
}

/** The props of react-router that an anchor does not have. `Link` does not give them to the anchor. */
const ROUTER_PROPS: ReadonlySet<string> = new Set(["replace", "state", "reloadDocument", "preventScrollReset", "relative"]);

/** This function gives the text of a path object, as `createPath` of react-router does. */
export const createPath = ({ pathname = "/", search = "", hash = "" }: Path): string => {
  const query = search === "" || search === "?" ? "" : search.startsWith("?") ? search : `?${search}`;
  const fragment = hash === "" || hash === "#" ? "" : hash.startsWith("#") ? hash : `#${hash}`;
  return `${pathname}${query}${fragment}`;
};

/** A link with no router: an anchor with the target as its `href`. A click loads the target as a page. */
export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link({ to, ...props }, ref) {
  const anchor = Object.fromEntries(Object.entries(props).filter(([name]) => !ROUTER_PROPS.has(name)));
  return createElement("a", { ...anchor, ref, href: typeof to === "string" ? to : createPath(to) });
});
