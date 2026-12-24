import { fakeClock } from "@mark1russell7/service/testing";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lookUntil } from "./look-until.ts";

describe("lookUntil", () => {
  it("looks at once with no timer, then once for each period, and leaves no timer", async () => {
    const clock = fakeClock();
    let looks = 0;
    const answer = lookUntil(async () => (++looks === 3 ? "ready" : undefined), { name: "test", everyMs: 1000, clock });
    await clock.advance(0);
    expect(looks).toBe(1);
    await clock.advance(999);
    expect(looks).toBe(1);
    await clock.advance(1);
    expect(looks).toBe(2);
    await clock.advance(1000);
    await expect(answer).resolves.toBe("ready");
    await clock.advance(10_000);
    expect(looks).toBe(3);
  });

  it("ends with the error of a look, and does not look again", async () => {
    const clock = fakeClock();
    let looks = 0;
    const answer = lookUntil(
      async () => {
        looks++;
        throw new Error("the look failed");
      },
      { name: "test", everyMs: 10, clock },
    );
    await expect(answer).rejects.toThrow("the look failed");
    await clock.advance(1000);
    expect(looks).toBe(1);
  });

  it("looks again at once after an abort between two looks and in a look", async () => {
    for (const during of [false, true]) {
      const clock = fakeClock();
      const controller = new AbortController();
      let looks = 0;
      const answer = lookUntil(
        async () => {
          looks++;
          if (controller.signal.aborted) return "abort";
          if (during) controller.abort();
          return undefined;
        },
        { name: "test", everyMs: 60_000, clock, signal: controller.signal },
      );
      await clock.advance(0);
      if (!during) {
        expect(looks).toBe(1);
        controller.abort();
      }
      // The fake clock does not move, so only the abort can start the second look.
      await expect(answer).resolves.toBe("abort");
      expect(looks).toBe(2);
    }
  });
});

describe("the waits of the sink", () => {
  it.each(["service.ts", "store.ts"])("has no timer of its own in %s: each wait is a look of the shared loop", (file) => {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(source).toContain("lookUntil");
    expect(source).not.toMatch(/setTimeout|clock\.after\(/);
  });
});
