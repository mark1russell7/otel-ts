/**
 * The meter provider of the batch processors of otel-ts, for the metrics of the SDK about itself
 * (`otel.sdk.processor.span.processed` and `otel.sdk.processor.log.processed`, each with `error.type`).
 * The browser entries and the Node entries use it.
 */
import { createNoopMeter, type Counter, type Meter, type MeterProvider } from "@opentelemetry/api";

/**
 * This function gives a meter provider that passes only the counts of lost records, thus the points of a counter with
 * `error.type`. It calls `provider` at the first loss, because a program makes the processors before its meter provider.
 * A program with no loss gets no metric from here: with one, a program that only traces has an export of metrics at its
 * stop, and waits for the retries of that export.
 */
export function lossMeters(provider: () => Pick<MeterProvider, "getMeter">): MeterProvider {
  return {
    getMeter: (scope, version, options) => {
      const lossCounter = (name: string, counterOptions?: Parameters<Meter["createCounter"]>[1]): Counter => {
        let counter: Counter | undefined;
        return {
          add: (count, attributes) => {
            if (attributes?.["error.type"] === undefined) return;
            (counter ??= provider().getMeter(scope, version, options).createCounter(name, counterOptions)).add(count, attributes);
          },
        };
      };
      // The no-op meter is one shared object, so this object only inherits from it.
      return Object.assign(Object.create(createNoopMeter()) as Meter, { createCounter: lossCounter });
    },
  };
}
