/**
 * The state of a sink that is older than a route. The procedures of the sink refuse such a query with the code
 * `SINK_TOO_OLD`. The error can also be a copy with only the code and the message, or an error record with its facts as
 * attributes. This module reads each of these shapes.
 */
import { isRecord, recordOf, textOf } from "@mark1russell7/optional/read";

/** The code of the error of a query that needs a newer sink */
export const SINK_TOO_OLD = "SINK_TOO_OLD";

/** The attribute of an error record with the first version of the sink that has the route */
export const ATTR_VERSION_NEEDED = "sink.version.needed";

/** The steps that upgrade the sink on its computer, in their order */
export const UPGRADE_STEPS: readonly string[] = ["npm install --global @mark1russell7/otel-sink", "otel-sink service restart"];

/** The facts of a sink that is too old for a query */
export interface TooOld {
  /** The first version of the sink with the route, for example `0.4.12`, or undefined when the error does not give it */
  readonly needs: string | undefined;
}

/** A version of SemVer, for example `0.4.12` */
const VERSION = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;

/** The version in the message of the error: the site sends only the code and the message. */
const IN_MESSAGE = /older than version (\d+\.\d+\.\d+(?:-[\w.-]*\w)?)/;

/**
 * This function gives the facts of an error with the code `SINK_TOO_OLD`, and undefined for each other error. It reads
 * the version from the field `needs`, then from the attribute `sink.version.needed` of the error or of its error record,
 * then from the message.
 */
export const tooOldOf = (error: unknown): TooOld | undefined => {
  if (!isRecord(error) || error["code"] !== SINK_TOO_OLD) return undefined;
  const given = [textOf(error, "needs"), textOf(recordOf(error, "attributes"), ATTR_VERSION_NEEDED), textOf(recordOf(recordOf(error, "record"), "attributes"), ATTR_VERSION_NEEDED)];
  const needs = given.find((version) => version !== undefined && VERSION.test(version));
  return { needs: needs ?? IN_MESSAGE.exec(textOf(error, "message") ?? "")?.[1] };
};
