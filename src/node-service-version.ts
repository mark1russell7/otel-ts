/**
 * The `service.version` of a Node start, for the metric views. It has its own file, because the entry `/node/context`
 * loads node-registration.ts and makes no metric views: each function there adds to the heap of that entry.
 */
import type { Attributes } from "@opentelemetry/api";
import { envDetector } from "@opentelemetry/resources";
import { nodeResourceDetectors } from "./node-registration.js";

/**
 * The `service.version` of the resource of a start: `attributes`, else the detector `env` when the variables choose it.
 * The NodeSDK makes its resource in its start, after the metric views, so the views need the version before it.
 */
export function nodeServiceVersion(env: NodeJS.ProcessEnv, attributes: Attributes): string | undefined {
  const version = attributes["service.version"] ?? (nodeResourceDetectors(env, {}).includes(envDetector) ? envDetector.detect().attributes?.["service.version"] : undefined);
  return typeof version === "string" && version !== "" ? version : undefined;
}
