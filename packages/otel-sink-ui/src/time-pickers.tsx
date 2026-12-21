/**
 * The pickers of the time of the page next to the presets: the quick ranges, the time zone and the auto refresh.
 */
import { Combobox, type ComboboxOption } from "@grafana/ui";
import { useMemo, type ReactNode } from "react";
import { RANGE_BUTTONS, RANGE_PRESETS } from "./model.ts";
import { CALENDAR_RANGES } from "./range.ts";
import { REFRESH_INTERVALS } from "./refresh.ts";
import { offsetText, zoneOptions, type ZoneChoice } from "./time-zone.ts";

/** The options of the quick ranges list: the presets that have no button, and the calendar ranges */
const quickOptions: readonly ComboboxOption[] = [
  ...RANGE_PRESETS.filter((p) => !RANGE_BUTTONS.includes(p.id)).map((p) => ({ label: `Last ${p.label}`, value: p.id, group: "Relative" })),
  ...CALENDAR_RANGES.map((c) => ({ label: c.label, value: c.id, group: "Calendar" })),
];

/** The properties of the quick ranges list */
export interface QuickRangesProps {
  /** The id of the preset that is on now when it has no button, else null */
  readonly value: string | null;
  /** This function gets the id of a preset or of a calendar range */
  readonly onPick: (id: string) => void;
}

/** The list of quick ranges: more presets than the buttons, and the ranges of the calendar in the time zone of the page. */
export const QuickRanges = ({ value, onPick }: QuickRangesProps): ReactNode => (
  <div style={{ width: 150, flex: "0 0 auto" }}>
    <Combobox aria-label="Quick ranges" placeholder="More ranges" options={quickOptions as ComboboxOption[]} value={value} onChange={(option) => onPick(option.value)} />
  </div>
);

/** The properties of the time zone picker */
export interface ZonePickerProps {
  readonly zone: ZoneChoice;
  /** The instant that the offset in the label is for */
  readonly nowMs: number;
  readonly onZone: (zone: ZoneChoice) => void;
}

/** The time zone picker. The label of the shown zone has its offset from UTC. */
export const ZonePicker = ({ zone, nowMs, onZone }: ZonePickerProps): ReactNode => {
  const options = useMemo(() => zoneOptions() as ComboboxOption[], []);
  const current = options.find((o) => o.value === zone);
  return (
    <div style={{ width: 210, flex: "0 0 auto" }}>
      <Combobox
        aria-label="Time zone"
        options={options}
        value={current === undefined ? null : { ...current, label: `${current.label} · ${offsetText(nowMs, zone)}` }}
        onChange={(option) => onZone(option.value)}
      />
    </div>
  );
};

/** The properties of the auto refresh picker */
export interface RefreshPickerProps {
  /** The id of the interval of `REFRESH_INTERVALS` */
  readonly value: string;
  readonly onChange: (id: string) => void;
}

/** The auto refresh picker: off, and then each interval from 5 s to 1 d */
export const RefreshPicker = ({ value, onChange }: RefreshPickerProps): ReactNode => (
  <div style={{ width: 130, flex: "0 0 auto" }}>
    <Combobox
      aria-label="Auto refresh"
      options={REFRESH_INTERVALS.map((i) => ({ label: i.id === "off" ? "Refresh: off" : `Refresh: ${i.label}`, value: i.id }))}
      value={value}
      onChange={(option) => onChange(option.value)}
    />
  </div>
);
