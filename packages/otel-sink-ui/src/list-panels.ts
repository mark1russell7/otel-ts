/**
 * The rows of the alert list panel and of the dashboard list panel, with no React. The alerts come from the route
 * `alerts` of the sink. The dashboards come from the page: a sink has no dashboards of its own.
 */
import { fieldOf, numberOf, readArray, textOf } from "@mark1russell7/optional/read";
import { isFiring, stateRank, type AlertInstance, type AlertRuleRow } from "./alerts.ts";
import type { QueryCall } from "./dashboard.ts";
import { readCard, readFolder, searchCards, type DashboardCard, type DashboardFolder } from "./dashboard-manage.ts";
import { ALERT_ORDERS, ALERT_SHOWS } from "./panel-types.ts";

/** The most rows of a list panel with no option `limit` */
const LIST_LIMIT = 20;

/** The options of a list panel, as data */
type ListOptions = Readonly<Record<string, unknown>>;

/** This function gives the most rows of a list panel: the option `limit`, or 20. */
const limitOf = (options: ListOptions): number => Math.max(1, Math.floor(numberOf(options, "limit") ?? LIST_LIMIT));

/** One row of an alert list: a rule and one of its instances */
export interface AlertListRow {
  readonly rule: AlertRuleRow;
  readonly instance: AlertInstance;
}

/** The rows of a list panel, and the count of the rows after the limit */
export interface ListRows<Row> {
  readonly rows: readonly Row[];
  readonly more: number;
}

/** This function gives the first rows of a list, and the count of the rows after them. */
const cut = <Row>(all: readonly Row[], options: ListOptions): ListRows<Row> => {
  const rows = all.slice(0, limitOf(options));
  return { rows, more: all.length - rows.length };
};

/** This function gives an option from a list of values, or the fallback for another value. */
const oneOf = <Value extends string>(options: ListOptions, key: string, values: readonly Value[], fallback: Value): Value =>
  values.find((value) => value === options[key]) ?? fallback;

const byText = (a: string, b: string): number => a.localeCompare(b, "en");

/**
 * This function gives the rows of an alert list panel from the rules of the sink. The option `show` keeps the firing
 * instances, the firing and pending ones, or each one. The option `name` keeps the rules with this part in their title.
 * The option `order` gives the order: the worst state first, the title of the rule, or the newest state first.
 */
export const alertRows = (rules: readonly AlertRuleRow[], options: ListOptions): ListRows<AlertListRow> => {
  const show = oneOf(options, "show", ALERT_SHOWS, "active");
  const order = oneOf(options, "order", ALERT_ORDERS, "severity");
  const name = (textOf(options, "name") ?? "").trim().toLowerCase();
  const keep = ({ state }: AlertInstance): boolean => show === "all" || isFiring(state) || (show === "active" && state === "pending");
  const worst = (a: AlertListRow, b: AlertListRow): number => stateRank(a.instance.state) - stateRank(b.instance.state);
  const newest = (a: AlertListRow, b: AlertListRow): number => b.instance.sinceMs - a.instance.sinceMs;
  const title = (a: AlertListRow, b: AlertListRow): number => byText(a.rule.title, b.rule.title) || byText(a.instance.instance, b.instance.instance);
  const compare = {
    severity: (a: AlertListRow, b: AlertListRow) => worst(a, b) || newest(a, b) || title(a, b),
    name: (a: AlertListRow, b: AlertListRow) => title(a, b) || worst(a, b),
    newest: (a: AlertListRow, b: AlertListRow) => newest(a, b) || worst(a, b) || title(a, b),
  }[order];
  const all = rules
    .filter((rule) => rule.title.toLowerCase().includes(name))
    .flatMap((rule) => rule.instances.filter(keep).map((instance): AlertListRow => ({ rule, instance })))
    .sort(compare);
  return cut(all, options);
};

/** The dashboards of the page, for a dashboard list panel. The page gives it, for example as calls of its store. */
export interface DashboardSource {
  /** The cards of the dashboards that the reader can see, as values that `readCard` reads */
  readonly list: (call: QueryCall) => Promise<readonly unknown[]>;
  /** The folders, as values that `readFolder` reads. With them, the option `folder` also keeps the dashboards of the sub-folders. */
  readonly folders?: ((call: QueryCall) => Promise<readonly unknown[]>) | undefined;
  /** This function opens a dashboard. With none, a title of the list is only text. */
  readonly open?: ((uid: string) => void) | undefined;
}

/** The dashboards and the folders of a page, after the read */
export interface DashboardCards {
  readonly cards: readonly DashboardCard[];
  readonly folders: readonly DashboardFolder[];
}

/** This function reads the dashboards of the page. The calls of one read have one trace context. */
export const readDashboards = async (source: DashboardSource, call: QueryCall): Promise<DashboardCards> => {
  const [cards, folders] = await Promise.all([source.list(call), source.folders?.(call) ?? []]);
  return { cards: cards.flatMap((one) => readCard(one) ?? []), folders: folders.flatMap((one) => readFolder(one) ?? []) };
};

/** This function gives the rows of a dashboard list panel: the dashboards of its search, the starred ones first, then by title. */
export const dashboardRows = ({ cards, folders }: DashboardCards, options: ListOptions): ListRows<DashboardCard> =>
  cut(
    searchCards(
      cards,
      {
        text: textOf(options, "search"),
        tags: (readArray(fieldOf(options, "tags"), (tag) => (typeof tag === "string" ? tag : undefined)) ?? []).filter((tag) => tag !== undefined),
        starred: options["starred"] === true,
        folder: textOf(options, "folder"),
      },
      folders,
    ),
    options,
  );
