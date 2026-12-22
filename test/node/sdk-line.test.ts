import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isSdk2, lockedDependencies, sdk2Entries } from "../support/lockfile.js";

const LOCKFILE = readFileSync(new URL("../../pnpm-lock.yaml", import.meta.url), "utf8");

/** This function takes the versions off an edge, so an update of a package in the same line changes no list. */
const names = (edge: string): string => edge.replaceAll(/@[^@\s]+(?= ->|$)/g, "");

/** This function gives each edge of a lockfile one time by its names: the lockfile can hold two versions of a package. */
const entries = (lockfile: string): string[] => [...new Set(sdk2Entries(lockfile).map(names))];

/**
 * The packages that still bring the line 2 of the OpenTelemetry SDK. The list is exact, so the test fails in two cases:
 * - A new package brings the line 2. Find a version of it that uses the line 3.
 * - A package of the list does not bring it now. Take its row out. With no row of Faro, no SDK 2 is in an install.
 */
const KNOWN = [
  // Faro sends its items with the transformer of the line 2, and only a release of Faro can change it.
  "@grafana/faro-core -> @opentelemetry/otlp-transformer",
  // The test kit has the logs API as a peer. It is in the tests only, and it brings no SDK.
  "@mark1russell7/rigor-testkit -> @opentelemetry/api-logs",
];

describe("the line 2 of the OpenTelemetry SDK in the lockfile", () => {
  it("comes only from the known packages, and each known package still brings it", () => {
    expect(entries(LOCKFILE)).toEqual(KNOWN);
  });

  it("sees a new package that brings the line 2 in this lockfile", () => {
    const changed = LOCKFILE + "\n  '@acme/new@1.0.0':\n    dependencies:\n      '@opentelemetry/sdk-trace': 2.12.1(@opentelemetry/api@1.10.0)\n";
    expect(entries(changed)).toEqual(["@acme/new -> @opentelemetry/sdk-trace", ...KNOWN]);
  });

  it("is not the line of the SDK of this repository", () => {
    const sdk = [...lockedDependencies(LOCKFILE).keys()].filter((id) => /^@opentelemetry\/sdk-(?:trace|metrics)@3\./.test(id));
    expect(sdk.length).toBeGreaterThanOrEqual(2);
  });
});

describe("sdk2Entries", () => {
  const lockfile = (packages: string): string => `lockfileVersion: '9.0'\n---\nlockfileVersion: '9.0'\n\nsnapshots:\n\n${packages}`;

  it("gives a package that brings the line 2, with its peers off the version", () => {
    const text = lockfile(
      "  '@acme/new@1.2.0(@opentelemetry/api@1.10.0)':\n    dependencies:\n      '@opentelemetry/sdk-trace': 2.12.1(@opentelemetry/api@1.10.0)\n      '@opentelemetry/core': 3.1.2(@opentelemetry/api@1.10.0)\n\n" +
        "  '@opentelemetry/sdk-trace@2.12.1(@opentelemetry/api@1.10.0)':\n    dependencies:\n      '@opentelemetry/core': 2.12.1(@opentelemetry/api@1.10.0)\n\n  plain@1.0.0: {}\n",
    );
    expect(sdk2Entries(text)).toEqual(["@acme/new@1.2.0 -> @opentelemetry/sdk-trace@2.12.1"]);
    expect(names("@acme/new@1.2.0 -> @opentelemetry/sdk-trace@2.12.1")).toBe("@acme/new -> @opentelemetry/sdk-trace");
    expect([...lockedDependencies(text).keys()]).toEqual(["@acme/new@1.2.0", "@opentelemetry/sdk-trace@2.12.1", "plain@1.0.0"]);
  });

  it("knows the two version forms of the line 2", () => {
    expect(["@opentelemetry/core@2.0.0", "@opentelemetry/sdk-logs@0.223.2", "@opentelemetry/core@3.1.2", "@opentelemetry/sdk-node@0.301.2", "@opentelemetry/api@1.10.0", "@opentelemetry/instrumentation-long-task@0.69.0"].map(isSdk2)).toEqual([true, true, false, false, false, false]);
  });

  it("refuses a text with no packages", () => {
    expect(() => sdk2Entries("lockfileVersion: '9.0'")).toThrow(RangeError);
  });
});
