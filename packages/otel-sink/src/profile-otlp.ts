/**
 * The rows of an export of OTLP profiles (opentelemetry-proto 1.12.0, `v1development`). The signal is in development,
 * and a later version of the format can change. Thus this module is the only module that reads the format: a new
 * version changes this module, not the store or the queries.
 *
 * Each profile is one row, with one sample row for each stack of the profile. When the samples have links to spans, a
 * stack has one sample row for each span. A stack is a list of frames, the leaf
 * frame first, with the content hash of its frames. The store keeps each stack once.
 *
 * The path of a frame holds no home folder. A path in the working folder of the process is relative to that folder. A
 * path in a package is relative to the folder `node_modules`. Another path in a home folder starts with `~/`.
 */

import { canonicalJson, sha256Hex } from "@mark1russell7/rigor-generators";
import type { OtlpProfile, OtlpProfileFunction, OtlpProfileLink, OtlpProfileLocation, OtlpProfilesDictionary, ProfilesExport } from "@mark1russell7/otel-ts/otlp";
import { OtlpShapeError, resourceOf, scopeOf, type RowContext } from "./otlp.ts";

export type { ProfilesExport } from "@mark1russell7/otel-ts/otlp";

/** A frame of a stack: the name of the function, the path of its file, and the line (from 1, 0 when not known) */
export interface Frame {
  readonly name: string;
  readonly file: string;
  readonly line: number;
}

/** A stack of a sample: its frames as canonical JSON, the leaf frame first, and their content hash */
export interface StackRow {
  /** The SHA-256 of `frames`, as 64 hex digits. The store keeps one stack for each hash. */
  readonly hash: string;
  /** The frames, as canonical JSON text of a list of `Frame` */
  readonly frames: string;
}

/** The span that a sample ran in: its trace id (32 hex digits) and its span id (16 hex digits), in lower case */
export interface SampleSpan {
  readonly traceId: string;
  readonly spanId: string;
}

/** The samples of one stack in one profile, or of one stack in one span */
export interface SampleRow {
  readonly stack: StackRow;
  /** The span of the samples. It is not present when the export gives the samples no link to a span. */
  readonly span?: SampleSpan;
  /** The count of the occurrences of the stack */
  readonly count: number;
  /** The sum of the values of the occurrences, in the unit of the profile. For a CPU profile, the CPU time in nanoseconds. */
  readonly total: number;
  /**
   * The time of each occurrence from the start of the profile, in microseconds, as JSON text of a list of whole numbers.
   * Null when the export gives no times.
   */
  readonly offsetsUs: string | null;
}

/** A profile as a row of the store */
export interface ProfileRow extends RowContext {
  /** The id of the profile, as 32 hex digits, or null when the export gives none */
  readonly profileId: string | null;
  readonly service: string;
  readonly timeNs: bigint;
  readonly durationNs: bigint;
  /** The type of the values, for example `cpu` */
  readonly sampleType: string;
  /** The unit of the values, for example `nanoseconds` */
  readonly sampleUnit: string;
  /** The distance between two samples, in the unit of the period type, or null when the export gives none */
  readonly period: number | null;
  readonly samples: readonly SampleRow[];
}

/** The resource attribute of the working folder of a process (semantic conventions of OpenTelemetry) */
export const WORKING_DIRECTORY = "process.working_directory";

/** The name of a frame of a location with no line and no function: the address in hex, or this name */
const UNKNOWN_FRAME = "(unknown)";

const list = <T>(value: readonly T[] | undefined, what: string): readonly T[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new OtlpShapeError(`${what} is not a list`);
  return value;
};

/** A whole number of a field of the export: a number or a decimal string */
const whole = (value: string | number | undefined, what: string): bigint => {
  if (value === undefined || value === "") return 0n;
  try {
    return BigInt(value);
  } catch {
    throw new OtlpShapeError(`${what} is not a whole number: ${String(value)}`);
  }
};

/** An index into a table of the dictionary. An index past the end of the table is an error of the shape. */
const entry = <T>(table: readonly T[], index: number | undefined, what: string): T | undefined => {
  if (index === undefined || index === 0) return undefined;
  if (!Number.isSafeInteger(index) || index < 0 || index >= table.length) throw new OtlpShapeError(`${what} ${String(index)} is not in its table`);
  return table[index];
};

const slashes = (path: string): string => path.replaceAll("\\", "/");

/** The home folders of the common systems: `/Users/<name>/`, `/home/<name>/`, `/root/`, also after a drive letter */
const HOME = /^(?:[A-Za-z]:)?\/(?:(?:Users|home)\/[^/]+|root)(?=\/|$)/;

/**
 * This function gives the path of a frame with no home folder. `url` is the file of the frame, as a path or a `file:`
 * URL. `workingDirectory` is the working folder of the process, from its resource. A URL of another scheme, for
 * example `node:internal/timers`, does not change.
 *
 * - A path in the working folder is relative to it: `src/a.ts`.
 * - A path in a package is relative to the last folder `node_modules`: `@scope/name/dist/a.js`.
 * - Another path in a home folder starts with `~/`.
 */
export const framePath = (url: string, workingDirectory?: string): string => {
  let path = url;
  if (path.startsWith("file://")) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      path = path.slice("file://".length);
    }
    // A URL of a Windows path has a slash before the drive: file:///C:/a gives /C:/a.
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
  } else if (/^[a-z][a-z0-9+.-]+:/i.test(path) && !/^[A-Za-z]:[\\/]/.test(path)) return path;
  path = slashes(path);
  const packages = path.lastIndexOf("/node_modules/");
  if (packages >= 0) return path.slice(packages + "/node_modules/".length);
  if (workingDirectory !== undefined && workingDirectory !== "") {
    const root = slashes(workingDirectory).replace(/\/+$/, "");
    const same = (a: string, b: string): boolean => (/^[A-Za-z]:/.test(root) ? a.toLowerCase() === b.toLowerCase() : a === b);
    if (path.length > root.length + 1 && path[root.length] === "/" && same(path.slice(0, root.length), root)) return path.slice(root.length + 1);
  }
  return path.replace(HOME, "~");
};

/** The frames of one location, the leaf frame first. A location of inlined functions has one line for each function. */
const framesOf = (
  location: OtlpProfileLocation,
  dictionary: Required<Pick<OtlpProfilesDictionary, "functionTable" | "stringTable" | "mappingTable">>,
  workingDirectory: string | undefined,
): Frame[] => {
  const text = (index: number | undefined): string => entry(dictionary.stringTable, index, "a string index") ?? "";
  const lines = list(location.lines, "lines");
  if (lines.length === 0) {
    const mapping = entry(dictionary.mappingTable, location.mappingIndex, "mappingIndex");
    const address = whole(location.address, "address");
    const file = mapping === undefined ? "" : framePath(text(mapping.filenameStrindex), workingDirectory);
    return [{ name: address === 0n ? UNKNOWN_FRAME : `0x${address.toString(16)}`, file, line: 0 }];
  }
  return lines.map((line) => {
    const fn: OtlpProfileFunction | undefined = entry(dictionary.functionTable, line.functionIndex, "functionIndex");
    const name = text(fn?.nameStrindex) || text(fn?.systemNameStrindex) || UNKNOWN_FRAME;
    return { name, file: framePath(text(fn?.filenameStrindex), workingDirectory), line: Number(whole(line.line, "line")) };
  });
};

/** The id of a profile in hex: 16 bytes in base64 give 32 hex digits. All zero bytes is no id. */
const profileIdOf = (base64: string | undefined): string | null => {
  if (base64 === undefined || base64 === "") return null;
  let hex: string;
  try {
    hex = Buffer.from(base64, "base64").toString("hex");
  } catch {
    throw new OtlpShapeError(`profileId is not base64: ${base64}`);
  }
  return /^0*$/.test(hex) ? null : hex;
};

/** The id of a link in lower case. An id that is not hex is an error of the shape. An id with another length or of zeros is no id. */
const linkIdOf = (text: string | undefined, digits: number, what: string): string | undefined => {
  if (text === undefined || text === "") return undefined;
  if (typeof text !== "string" || !/^[0-9a-f]+$/i.test(text)) throw new OtlpShapeError(`${what} is not hex: ${String(text)}`);
  return text.length !== digits || /^0+$/.test(text) ? undefined : text.toLowerCase();
};

/** The span of a link of the dictionary, or undefined for no link and for a link with no valid ids */
const spanOfLink = (link: OtlpProfileLink | undefined): SampleSpan | undefined => {
  const traceId = linkIdOf(link?.traceId, 32, "linkTable.traceId");
  const spanId = linkIdOf(link?.spanId, 16, "linkTable.spanId");
  return traceId === undefined || spanId === undefined ? undefined : { traceId, spanId };
};

/** This function gives the samples of one profile, one row for each stack and span. Two samples of one stack in one span give one row. */
const samplesOf = (
  profile: OtlpProfile,
  dictionary: Required<Pick<OtlpProfilesDictionary, "functionTable" | "stringTable" | "mappingTable" | "locationTable" | "stackTable" | "linkTable">>,
  workingDirectory: string | undefined,
  timeNs: bigint,
  period: bigint,
): SampleRow[] => {
  const byStack = new Map<string, { stack: StackRow; span: SampleSpan | undefined; count: number; total: bigint; offsets: number[] | null }>();
  for (const sample of list(profile.samples, "samples")) {
    const stack = entry(dictionary.stackTable, sample.stackIndex, "stackIndex");
    const frames = list(stack?.locationIndices, "locationIndices").flatMap((index) => {
      const location = entry(dictionary.locationTable, index, "a location index");
      return location === undefined ? [] : framesOf(location, dictionary, workingDirectory);
    });
    const framesText = canonicalJson(frames, { form: "json" });
    const span = spanOfLink(entry(dictionary.linkTable, sample.linkIndex, "linkIndex"));
    const key = `${span?.traceId ?? ""}/${span?.spanId ?? ""}/${framesText}`;
    const values = list(sample.values, "values").map((value) => whole(value, "values"));
    const times = list(sample.timestampsUnixNano, "timestampsUnixNano").map((time) => whole(time, "timestampsUnixNano"));
    const count = Math.max(values.length, times.length, 1);
    const total = values.length > 0 ? values.reduce((sum, value) => sum + value, 0n) : BigInt(count) * period;
    const known = byStack.get(key);
    const offsets = times.length === 0 ? null : times.map((time) => Number((time - timeNs) / 1000n));
    if (known === undefined) {
      byStack.set(key, { stack: { hash: sha256Hex(framesText), frames: framesText }, span, count, total, offsets });
      continue;
    }
    known.count += count;
    known.total += total;
    known.offsets = known.offsets === null || offsets === null ? (known.offsets ?? offsets) : [...known.offsets, ...offsets];
  }
  return [...byStack.values()].map(({ stack, span, count, total, offsets }) => ({
    stack,
    ...(span === undefined ? {} : { span }),
    count,
    total: Number(total),
    offsetsUs: offsets === null ? null : JSON.stringify(offsets.sort((a, b) => a - b)),
  }));
};

/**
 * This function gives a row for each profile of an export of profiles, with its resource, its scope and the samples of
 * each stack and span. It throws an `OtlpShapeError` when an index is not in its table or a number is not a whole number.
 */
export const profileRows = (body: ProfilesExport): ProfileRow[] => {
  const given = body.dictionary ?? {};
  const dictionary = {
    functionTable: list(given.functionTable, "functionTable"),
    stringTable: list(given.stringTable, "stringTable"),
    mappingTable: list(given.mappingTable, "mappingTable"),
    locationTable: list(given.locationTable, "locationTable"),
    stackTable: list(given.stackTable, "stackTable"),
    linkTable: list(given.linkTable, "linkTable"),
  };
  const text = (index: number | undefined): string => entry(dictionary.stringTable, index, "a string index") ?? "";
  const rows: ProfileRow[] = [];
  for (const { resource: givenResource, scopeProfiles } of list(body.resourceProfiles, "resourceProfiles")) {
    const { service, resource } = resourceOf(givenResource);
    const directory = givenResource?.attributes?.find((attribute) => attribute.key === WORKING_DIRECTORY)?.value?.stringValue;
    for (const { scope: givenScope, profiles } of list(scopeProfiles, "scopeProfiles")) {
      const scope = scopeOf(givenScope);
      for (const profile of list(profiles, "profiles")) {
        const timeNs = whole(profile.timeUnixNano, "timeUnixNano");
        const period = whole(profile.period, "period");
        rows.push({
          profileId: profileIdOf(profile.profileId),
          service,
          timeNs,
          durationNs: whole(profile.durationNano, "durationNano"),
          sampleType: text(profile.sampleType?.typeStrindex),
          sampleUnit: text(profile.sampleType?.unitStrindex),
          period: profile.period === undefined ? null : Number(period),
          samples: samplesOf(profile, dictionary, directory, timeNs, period),
          resource,
          scope,
        });
      }
    }
  }
  return rows;
};
