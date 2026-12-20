/**
 * The controls of the display options of the logs view, above the list of the records.
 */
import { Button, RadioButtonGroup } from "@grafana/ui";
import type { ReactNode } from "react";
import type { LogOptions, LogOrder } from "./log-options.ts";

const ORDERS: readonly { readonly label: string; readonly value: LogOrder }[] = [
  { label: "Newest first", value: "newest" },
  { label: "Oldest first", value: "oldest" },
];

const TOGGLES = [
  { key: "wrap", label: "Wrap lines" },
  { key: "time", label: "Show time" },
  { key: "dedup", label: "Dedup" },
] as const;

interface BarProps {
  readonly options: LogOptions;
  readonly onChange: (options: LogOptions) => void;
}

/** The order of the list, and one toggle button for each of the other options */
export const LogOptionsBar = ({ options, onChange }: BarProps): ReactNode => (
  <div role="group" aria-label="Display options" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginTop: 12 }}>
    <RadioButtonGroup aria-label="Order" options={[...ORDERS]} value={options.order} onChange={(order) => onChange({ ...options, order })} size="sm" />
    {TOGGLES.map(({ key, label }) => (
      <Button key={key} size="sm" variant={options[key] ? "primary" : "secondary"} aria-pressed={options[key]} onClick={() => onChange({ ...options, [key]: !options[key] })}>
        {label}
      </Button>
    ))}
  </div>
);
