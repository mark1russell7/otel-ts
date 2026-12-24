/**
 * The units of the series of a metric. A metric of OpenTelemetry has its unit in the form of UCUM, for example `s`,
 * `By` or `{request}`. The chart and the list of the series write each value with the unit formats of Grafana, so the
 * axis and the list agree. This is the reason that the map of the units is here and not in `@mark1russell7/quantity`:
 * the axis of a chart takes only an id of a Grafana format. This module has no React and no browser API, so the tests run it in Node.js.
 */
import { formattedValueToString, getValueFormat } from "@grafana/data";
import { valueText } from "./model.ts";
import { flameValueText } from "./profiles.ts";

/** The unit of Grafana for each unit of UCUM that OpenTelemetry uses often */
const GRAFANA_UNITS: ReadonlyMap<string, string> = new Map([
  ["ns", "ns"],
  ["us", "µs"],
  ["ms", "ms"],
  ["s", "s"],
  ["min", "m"],
  ["h", "h"],
  ["d", "d"],
  ["By", "bytes"],
  ["KiBy", "kbytes"],
  ["MiBy", "mbytes"],
  ["GiBy", "gbytes"],
  ["By/s", "binBps"],
  ["bit", "bits"],
  ["bit/s", "bps"],
  ["1", "none"],
  ["%", "percent"],
  ["Hz", "hertz"],
  ["Cel", "celsius"],
  ["W", "watt"],
  ["V", "volt"],
  ["A", "amp"],
]);

/**
 * This function gives the unit of Grafana for a unit of UCUM. A unit with no format of its own gives a suffix with no
 * braces. For example `{request}` gives the suffix `request`, and 7 shows as `7 request`.
 */
export const grafanaUnit = (ucum: string): string => GRAFANA_UNITS.get(ucum) ?? `suffix:${ucum.replaceAll(/[{}]/g, "")}`;

/**
 * This function gives the text of a value with its unit of UCUM, for example `1.50 MiB` for 1572864 and `By`. With no
 * unit, it gives the text of `valueText`.
 */
export const unitValueText = (value: number, ucum: string | undefined): string =>
  ucum === undefined ? valueText(value) : formattedValueToString(getValueFormat(grafanaUnit(ucum))(value)).trim();

/** This function gives the text of a value of a profile. A count of bytes gets the binary units, for example `1.50 MiB`. */
export const profileValueText = (value: number, unit: string): string => (unit === "bytes" ? unitValueText(value, "By") : flameValueText(value, unit));
