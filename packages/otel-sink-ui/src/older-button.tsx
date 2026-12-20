/**
 * The button under a list of pages: it loads the next page of the list. The logs view and the trace search use it.
 */
import { Alert, Button } from "@grafana/ui";
import type { ReactNode } from "react";
import type { Pages } from "./shared.ts";

/** The button that loads the next page of a list, and the problem of its last load */
export const OlderButton = ({ pages, noun }: { readonly pages: Pages<unknown>; readonly noun: string }): ReactNode =>
  pages.load.state !== "done" || pages.next === null ? null : (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, margin: "12px 0" }}>
      {pages.older.state === "failed" ? <Alert severity="error" title={`The load of older ${noun} failed`}>{pages.older.problem}</Alert> : null}
      <Button size="sm" variant="secondary" icon="angle-down" data-testid="load-older" disabled={pages.older.state === "loading"} onClick={pages.loadOlder}>
        {pages.older.state === "loading" ? "Loading…" : `Load older ${noun}`}
      </Button>
    </div>
  );
