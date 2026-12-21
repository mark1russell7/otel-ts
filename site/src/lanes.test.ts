/**
 * These tests hold the width of the wire lanes. A packet of the newest export sits at the right end of its track. The packet and its
 * hit area must stay inside the lane, or the lane grows a scroll bar and the page check of the site fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { packetSize } from "./views.ts";

const css = readFileSync(join(process.cwd(), "src", "style.css"), "utf8");

/** This function reads the pixels of one declaration of a rule. */
function pixels(selector: string, property: string): number {
  const rule = new RegExp(`^${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`, "m").exec(css)?.[1] ?? "";
  const value = new RegExp(`${property}:\\s*(-?\\d+)px`).exec(rule)?.[1];
  if (value === undefined) throw new Error(`no ${property} in ${selector}`);
  return Number(value);
}

describe("the wire lanes", () => {
  it("keep the largest packet and its hit area inside the lane", () => {
    const reach = packetSize(Number.MAX_SAFE_INTEGER) / 2 + -pixels(".packet::after", "inset");
    expect(pixels(".lane-track", "margin-right")).toBeGreaterThanOrEqual(reach);
  });
});
