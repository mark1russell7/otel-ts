import { describe, expect, it } from "vitest";
import { grafanaUnit, unitValueText } from "./units.ts";

describe("units", () => {
  it("gives the unit of Grafana for the units of UCUM that OpenTelemetry uses often", () => {
    expect(["s", "ms", "us", "By", "MiBy", "By/s", "bit/s", "1", "%", "Cel"].map(grafanaUnit)).toEqual(["s", "ms", "µs", "bytes", "mbytes", "binBps", "bps", "none", "percent", "celsius"]);
  });

  it("gives a suffix with no braces for a unit with no format of its own", () => {
    expect(grafanaUnit("{request}")).toBe("suffix:request");
    expect(grafanaUnit("{row}/s")).toBe("suffix:row/s");
    expect(grafanaUnit("req")).toBe("suffix:req");
  });

  it("writes a value with its unit: seconds and bytes on their scale, a count with its annotation", () => {
    expect(unitValueText(0.0123, "s")).toBe("12.3 ms");
    expect(unitValueText(0.000004, "s")).toBe("4 µs");
    expect(unitValueText(1_572_864, "By")).toBe("1.50 MiB");
    expect(unitValueText(52_428_800, "By")).toBe("50 MiB");
    expect(unitValueText(1024, "By/s")).toBe("1 KiB/s");
    expect(unitValueText(45, "%")).toBe("45%");
    expect(unitValueText(7, "{request}")).toBe("7 request");
    expect(unitValueText(0, "s")).toBe("0 s");
  });

  it("writes a value with no unit as valueText does", () => {
    expect(unitValueText(1234.5, undefined)).toBe("1230");
    expect(unitValueText(3, undefined)).toBe("3");
  });
});
