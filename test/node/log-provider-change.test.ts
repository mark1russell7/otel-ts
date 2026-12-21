/**
 * A program can replace its global logger provider: it stops one and starts a second one. A test file after a test
 * file in one worker does this. A logger of `diagnostics()` must give each record to the provider of that moment.
 *
 * The API keeps the first delegate of each proxy logger, also after `logs.disable()`. Thus each case here makes the
 * logger of the diagnostics at a different moment, and then replaces the provider.
 */
import { afterEach, describe, expect, it } from "vitest";
import { captureTelemetry, type TelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { diagnostics, type Diagnostics } from "../../src/log.js";

/** The stop of each provider that a test started */
const stops: Array<() => Promise<void>> = [];

/** Start a capture as the global provider. It gives the capture and the removal of its provider. */
function start(): { readonly capture: TelemetryCapture; readonly remove: () => void } {
  const capture = captureTelemetry();
  const remove = capture.register();
  stops.push(async () => {
    remove();
    await capture.shutdown();
  });
  return { capture, remove };
}

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const bodies = async (capture: TelemetryCapture): Promise<unknown[]> => (await capture.logRecords()).map((record) => record.body);

/** Emit one record of each of the four levels */
function emitAll(log: Diagnostics, from: string): void {
  log.debug(`${from} debug`);
  log.info(`${from} info`);
  log.warn(`${from} warn`);
  log.error(`${from} error`);
}

const all = (from: string): string[] => ["debug", "info", "warn", "error"].map((level) => `${from} ${level}`);

describe("diagnostics() and a second logger provider", () => {
  it.each([
    ["before the first provider", true],
    ["while the first provider is the global provider", false],
  ])("gives each record to the provider of that moment, with a logger made %s", async (_when, early) => {
    const before = early ? diagnostics("@example/replaced") : undefined;
    const first = start();
    const log = before ?? diagnostics("@example/replaced");
    emitAll(log, "first");
    expect(await bodies(first.capture)).toEqual(all("first"));
    first.remove();

    const second = start();
    emitAll(log, "second");

    expect(await bodies(second.capture)).toEqual(all("second"));
    expect(await bodies(first.capture)).toEqual(all("first"));
  });

  it("gives its records to a provider that starts after logs.disable(), with a logger that had no record yet", async () => {
    const log = diagnostics("@example/disabled-first");
    start().remove();

    const { capture } = start();
    log.info("after the disable");

    expect(await bodies(capture)).toEqual(["after the disable"]);
  });

  it("gives no record to a removed provider", async () => {
    const log = diagnostics("@example/removed");
    const { capture, remove } = start();
    log.info("with the provider");
    remove();

    expect(log.enabled("error")).toBe(false);
    emitAll(log, "without a provider");

    expect(await bodies(capture)).toEqual(["with the provider"]);
  });
});
