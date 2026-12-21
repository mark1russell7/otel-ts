/**
 * The controls of the time range next to the presets: a shift back, a zoom out, a shift forward and the form of an
 * absolute range.
 */
import { Button, Input } from "@grafana/ui";
import { useId, useState, type ReactNode } from "react";
import type { TimeRange } from "./model.ts";
import { BROWSER_ZONE, type ZoneChoice } from "./time-zone.ts";
import { absoluteRange, instantText, rangeText, type RangeProblem } from "./range.ts";

/** The properties of the range controls */
export interface RangeControlsProps {
  /** The range that the views show now */
  readonly range: TimeRange;
  /** True when the range is an absolute range, and not a preset */
  readonly absolute: boolean;
  readonly onBack: () => void;
  readonly onForward: () => void;
  readonly onZoomOut: () => void;
  /** This function gets the range of the form */
  readonly onAbsolute: (range: TimeRange) => void;
  /** The time zone of the typed times and of the text of the range. The default is the zone of the browser. */
  readonly zone?: ZoneChoice | undefined;
}

/** The controls of the time range. The form of an absolute range opens with the times of the shown range. */
export const RangeControls = ({ range, absolute, onBack, onForward, onZoomOut, onAbsolute, zone = BROWSER_ZONE }: RangeControlsProps): ReactNode => {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [problem, setProblem] = useState<RangeProblem | undefined>(undefined);
  const problemId = useId();
  const toggle = (): void => {
    if (!open) {
      setFrom(instantText(range.fromMs, zone));
      setTo(instantText(range.toMs, zone));
      setProblem(undefined);
    }
    setOpen(!open);
  };
  return (
    <>
      <span role="group" aria-label="Move the time range" style={{ display: "inline-flex", gap: 4 }}>
        <Button size="sm" variant="secondary" icon="angle-left" aria-label="Earlier range" tooltip="Move back by half the range" onClick={onBack} />
        <Button size="sm" variant="secondary" icon="search-minus" aria-label="Zoom out" tooltip="Two times the range" onClick={onZoomOut} />
        <Button size="sm" variant="secondary" icon="angle-right" aria-label="Later range" tooltip="Move forward by half the range" onClick={onForward} />
        <Button size="sm" variant={absolute ? "primary" : "secondary"} aria-expanded={open} onClick={toggle}>
          {absolute ? rangeText(range, zone) : "From / to"}
        </Button>
      </span>
      {open ? (
        <form
          aria-label="Absolute time range"
          style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", flex: "1 0 100%", justifyContent: "flex-end" }}
          onSubmit={(event) => {
            event.preventDefault();
            const read = absoluteRange(from, to, zone);
            if (read.tag === "err") {
              setProblem(read.error);
              return;
            }
            onAbsolute(read.value);
            setOpen(false);
          }}
        >
          <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            From
            <Input
              width={22}
              aria-label="From"
              value={from}
              invalid={problem?.field === "from"}
              aria-describedby={problemId}
              spellCheck={false}
              onChange={(e) => setFrom(e.currentTarget.value)}
            />
          </label>
          <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            To
            <Input
              width={22}
              aria-label="To"
              value={to}
              invalid={problem?.field === "to"}
              aria-describedby={problemId}
              spellCheck={false}
              onChange={(e) => setTo(e.currentTarget.value)}
            />
          </label>
          <Button size="sm" type="submit">
            Apply
          </Button>
          <span id={problemId} role="status" style={{ flex: "1 0 100%", textAlign: "right" }}>
            {problem?.message ?? ""}
          </span>
        </form>
      ) : null}
    </>
  );
};
