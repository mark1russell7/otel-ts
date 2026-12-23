/**
 * The query of a panel, with no React and no browser API: the checks of `query-check.ts`, and the example queries of
 * each language for the query editor.
 */
import { PROMQL_EXAMPLES } from "./metrics.ts";
import { LOGQL_EXAMPLES, type QueryExample } from "./model.ts";
import type { QueryLang } from "./query-check.ts";
import { TRACEQL_EXAMPLES } from "./traceql.ts";

export * from "./query-check.ts";

/** The example queries of each language, for the buttons of the query editor */
export const QUERY_SNIPPETS: Readonly<Record<QueryLang, readonly QueryExample[]>> = { promql: PROMQL_EXAMPLES, logql: LOGQL_EXAMPLES, traceql: TRACEQL_EXAMPLES };
