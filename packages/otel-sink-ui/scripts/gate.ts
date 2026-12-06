// The reader of the screenshot gate: from the DOM of the frame page, the facts of the demo and the problems. It has no
// browser and no file, so a test can give it a DOM.

/** The facts of one screenshot of the demo, and the GATE lines of its catcher */
export interface GateRead {
  readonly records: number;
  readonly charts: number;
  readonly tabs: number;
  readonly viewport: number;
  readonly page: number;
  readonly lines: readonly string[];
  readonly problems: readonly string[];
}

/** The one refusal that the gate accepts: zod tests eval once, catches the refusal and does not use eval. */
const ACCEPTED = /^GATE csp script-src eval$/;

/**
 * This function reads the DOM of the frame page (`--dump-dom`). It reads the copy of the demo DOM in its template, and
 * the report element of the catcher in that copy. `name` starts each problem, and `width` is the width of the screen.
 */
export function readGate(top: string, name: string, width: number): GateRead {
  // Only the copy of the demo DOM in the template.
  const dom = /<template id="demo-dom">([\s\S]*)<\/template>/.exec(top)?.[1] ?? "";
  const count = (re: RegExp): number => (dom.match(re) ?? []).length;
  const records = count(/<li data-severity=/g);
  const charts = count(/class="u-over"/g);
  const tabs = count(/role="tab"/g);
  // Only the report element: the source of the catcher has the word GATE too.
  const reportTag = /<pre id="gate-report"([^>]*)>([^<]*)<\/pre>/.exec(dom);
  const attr = (key: string): string => new RegExp(`data-${key}="([^"]*)"`).exec(reportTag?.[1] ?? "")?.[1] ?? "";
  // A line can end in "\r" on Windows: trim each line before the compare.
  const lines = [...new Set((reportTag?.[2] ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("GATE ")))];
  const viewport = Number(attr("viewport"));
  const client = Number(attr("client"));
  const page = Number(attr("page"));
  const problems: string[] = [];
  if (reportTag === null) problems.push(`${name}: the demo has no report of the catcher`);
  if (viewport !== width) problems.push(`${name}: the screen is ${viewport} px wide, not ${width} px`);
  if (page > client) problems.push(`${name}: the page is ${page} px wide, wider than its screen of ${client} px (${attr("over").replaceAll("&gt;", ">")})`);
  if (attr("wide") !== "") problems.push(`${name}: a form control is wider than its box: ${attr("wide")}`);
  if (records === 0) problems.push(`${name}: the logs view shows no record`);
  if (charts === 0) problems.push(`${name}: the log volume chart did not render`);
  if (tabs < 4) problems.push(`${name}: the tabs did not render`);
  for (const line of lines) if (!ACCEPTED.test(line)) problems.push(`${name}: ${line}`);
  return { records, charts, tabs, viewport, page, lines, problems };
}
