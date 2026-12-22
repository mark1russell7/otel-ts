/**
 * The state of a query box, and the list of the recent queries under it. A press on a recent query runs it again. This
 * file loads no code of Grafana, so the tests run it in a DOM with no browser.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { browserHistory, type QueryHistory, type QueryLanguage } from "./history.ts";
import { colorsOf } from "./shared.ts";

/** The state of a query box: the text in the box, the query that runs and the recent queries */
export interface QueryBoxState {
  /** The query language of the box */
  readonly language: QueryLanguage;
  /** The text in the box */
  readonly draft: string;
  readonly setDraft: (text: string) => void;
  /** The query that runs. Each run is a new object, so the same query runs again. Give it to the keys of the load. */
  readonly run: { readonly text: string };
  /** This function puts a query in the box, runs it and adds it to the history. */
  readonly start: (text: string) => void;
  readonly input: RefObject<HTMLInputElement | null>;
  /** This function puts the last query back in the box, and selects the character at a position. */
  readonly showPosition: (position: number) => void;
  /** The recent queries of the language, with the newest first */
  readonly recent: readonly string[];
  /** This function reads the recent queries again, for the queries of another tab of the browser. */
  readonly readRecent: () => void;
}

/** The options of a query box */
export interface QueryBoxOptions {
  readonly language: QueryLanguage;
  /** The query that runs first, when it is given. The history does not get it, because the reader did not start it here. */
  readonly first?: string | undefined;
  /** This function gets each query that runs. */
  readonly onRun?: ((text: string) => void) | undefined;
  /** The history of the queries. The default is the history of this browser. */
  readonly history?: QueryHistory | undefined;
}

/** This hook gives the state of a query box. */
export const useQueryBox = ({ language, first, onRun, history = browserHistory }: QueryBoxOptions): QueryBoxState => {
  const [draft, setDraft] = useState(first ?? "");
  const [run, setRun] = useState({ text: first ?? "" });
  const [recent, setRecent] = useState(() => history.list(language));
  const input = useRef<HTMLInputElement | null>(null);
  const readRecent = (): void => setRecent(history.list(language));
  const start = (text: string): void => {
    setDraft(text);
    setRun({ text });
    history.add({ language, query: text });
    readRecent();
    onRun?.(text);
  };
  const showPosition = (position: number): void => {
    setDraft(run.text);
    requestAnimationFrame(() => {
      const element = input.current;
      if (element === null) return;
      element.focus();
      element.setSelectionRange(position, Math.min(position + 1, element.value.length));
    });
  };
  return { language, draft, setDraft, run, start, input, showPosition, recent, readRecent };
};

interface RecentQueriesProps {
  readonly box: QueryBoxState;
  readonly theme: GrafanaTheme2;
}

/**
 * The recent queries of a query box: a button that opens the list, and one button for each query. A query button runs
 * its query, closes the list and moves the focus to the box. With no recent query, it shows nothing.
 */
export const RecentQueries = ({ box, theme }: RecentQueriesProps): ReactNode => {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const c = colorsOf(theme);
  if (box.recent.length === 0) return null;
  return (
    <div style={{ margin: "8px 0", fontSize: theme.typography.bodySmall.fontSize }}>
      <button
        type="button"
        data-testid="recent-queries"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => {
          if (!open) box.readRecent();
          setOpen(!open);
        }}
        style={{ padding: "2px 8px", border: `1px solid ${c.border}`, borderRadius: 2, background: "none", cursor: "pointer" }}
      >
        <span aria-hidden="true">{open ? "▾" : "▸"}</span> Recent queries ({box.recent.length})
      </button>
      {open ? (
        <ol id={listId} aria-label={`Recent ${box.language} queries`} style={{ listStyle: "none", margin: "4px 0 0", padding: 0, maxHeight: 240, overflowY: "auto", border: `1px solid ${c.border}` }}>
          {box.recent.map((query) => (
            <li key={query} data-recent-query="">
              <button
                type="button"
                title="Run this query again"
                onClick={() => {
                  box.start(query);
                  setOpen(false);
                  box.input.current?.focus();
                }}
                style={{
                  width: "100%",
                  padding: "4px 8px",
                  border: 0,
                  background: "none",
                  cursor: "pointer",
                  textAlign: "left",
                  fontFamily: theme.typography.fontFamilyMonospace,
                  overflowWrap: "anywhere",
                }}
              >
                {query}
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
};
