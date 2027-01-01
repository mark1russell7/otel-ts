/** The files of the registry of the repository (`semconv/`) that the tests of the sink make and compare. */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

/** The folder of the registry */
const semconv = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "semconv");

/** This function reads a file of the registry, with the line ends of Linux. */
export const registryText = (file: string): string => readFileSync(resolve(semconv, file), "utf8").replaceAll("\r\n", "\n");

/** This function compares a file of the registry with its text, and writes it first when `UPDATE_SEMCONV_SAMPLES=1`. */
export const pinned = (file: string, text: string): void => {
  if (process.env["UPDATE_SEMCONV_SAMPLES"] === "1") writeFileSync(resolve(semconv, file), text);
  expect(registryText(file)).toBe(text);
};
