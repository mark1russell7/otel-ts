/**
 * The buttons "CSV" and "JSON" over the rows of a view. A press saves the rows that the view has as a file. It sends no
 * query.
 */
import { Button } from "@grafana/ui";
import type { ReactNode } from "react";
import { csvText, jsonText, type ViewFile } from "./download.ts";

/** This function saves a text as a file of the browser. */
const save = (fileName: string, text: string, type: string): void => {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // The browser reads the blob after the click, so the URL stays for a short time.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/** The two download buttons of a view */
export const DownloadButtons = ({ name, table, json }: ViewFile): ReactNode => {
  const fileName = (extension: string): string => `${name}-${new Date().toISOString().replace(/[:.]/g, "-")}.${extension}`;
  return (
    <div role="group" aria-label="Download" style={{ display: "flex", justifyContent: "flex-end", gap: 4, margin: "8px 0 4px" }}>
      {/* The byte order mark tells a spreadsheet that the text is UTF-8. */}
      <Button size="sm" variant="secondary" fill="text" icon="download-alt" data-testid="download-csv" aria-label="Download CSV" onClick={() => save(fileName("csv"), `﻿${csvText(table())}`, "text/csv;charset=utf-8")}>
        CSV
      </Button>
      <Button size="sm" variant="secondary" fill="text" icon="download-alt" data-testid="download-json" aria-label="Download JSON" onClick={() => save(fileName("json"), jsonText(json()), "application/json")}>
        JSON
      </Button>
    </div>
  );
};
