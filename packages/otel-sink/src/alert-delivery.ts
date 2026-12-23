/**
 * The delivery of the notices for the command `otel-sink`. The command has no code of a host, so it cannot take the
 * option `onNotification`. The variable `SINK_ALERT_DELIVERY` names a module, and its default export is that function.
 * Thus the sink itself has no code of a notification service, and it sends nothing on the network.
 */
import { createRequire } from "node:module";
import type { AlertEngineOptions } from "./alerting.ts";

/** The function that delivers a notice: the option `onNotification` */
export type AlertDelivery = NonNullable<AlertEngineOptions["onNotification"]>;

/**
 * This function loads the delivery function: the default export of a module. The specifier is the absolute path of a
 * file, or the name of a package that is next to the sink. A relative path gives a `RangeError`, because its meaning
 * depends on the folder of the start. A default export that is not a function also gives a `RangeError`. The load is
 * synchronous, so the module cannot have an `await` at its top level.
 */
export const alertDeliveryOf = (specifier: string): AlertDelivery => {
  if (/^\.{1,2}([\\/]|$)/.test(specifier)) throw new RangeError(`the delivery module "${specifier}" must be an absolute path or the name of a package`);
  const module = createRequire(import.meta.url)(specifier) as { readonly default?: unknown };
  if (typeof module.default !== "function") throw new RangeError(`the delivery module "${specifier}" must have a function as its default export`);
  return module.default as AlertDelivery;
};
