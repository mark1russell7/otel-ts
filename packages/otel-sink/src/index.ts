import { kubernetes, localDev, service, workerLoop } from "@mark1russell7/service";
import type { DependencyHandle, Profile, ServiceBuilder } from "@mark1russell7/service";
import { probeServer } from "@mark1russell7/service/http";
import { diagnostics } from "@mark1russell7/otel-ts/log";
import { context, SpanStatusCode, trace, type Context } from "@opentelemetry/api";
import { alertEngine, type AlertEngine, type AlertEngineOptions, type AlertingConfig, type AlertNotification, type DeliveryContext } from "./alerting.ts";
import { attachApi, type NoteWriter, type SilenceWriter, type SinkIdentity } from "./api.ts";
import { type CoverageCheck, coverageCheck } from "./coverage-check.ts";
import { exportLag } from "./export-lag.ts";
import { coverageGateProblems, type CoverageGateConfig } from "./coverage-floor.ts";
import { DEFAULT_RETENTION, type RetentionRules } from "./retention.ts";
import { type ShapeCheck, type ShapeCheckOptions, shapeCheck } from "./shape-check.ts";
import type { TrustBaggage } from "./served.ts";
import { sloProblems, type Slo } from "./slo.ts";
import { openStore, type Store } from "./store.ts";

export { annotationApi, annotationRouteOf, annotationWindowOf, attachApi, coverageWindowOf, errorWindowOf, eventWindowOf, flameSpansWindowOf, flameWindowOf, grafana, logqlWindowOf, nameWindowOf, pointWindowOf, promqlWindowOf, receiver, silenceApi, silenceRouteOf, stitchWindowOf, traceqlWindowOf, traceWindowOf, windowOf, ANNOTATION_ROUTES, GRAFANA_ROUTES, MAX_BODY_BYTES, QUERY_ROUTES, RECEIVER_ROUTES, SILENCE_ROUTES, WRITE_ROUTES, type ApiOptions, type NoteAction, type NoteWriter, type SilenceAction, type SilenceWriter, type SinkIdentity } from "./api.ts";
export * from "./annotations.ts";
export * from "./note-writers.ts";
export * from "./silence-writers.ts";
export { type TokenWriterEntry, type TokenWritersConfig } from "./token-writers.ts";
export * from "./alerting.ts";
export * from "./alert-delivery.ts";
export { matchesAll, type LabelMatcher } from "./matchers.ts";
export * from "./silences.ts";
export * from "./coverage.ts";
export * from "./coverage-floor.ts";
export * from "./cardinality.ts";
export * from "./coverage-check.ts";
export { COVERAGE_MEASURES, coverageSeries, type CoverageMeasure } from "./coverage-series.ts";
export * from "./export-lag.ts";
export * from "./intake.ts";
export * from "./metrics.ts";
// The names one by one: `resourceOf` and `scopeOf` of the module are for the converter of profiles only.
export {
  attributesOf,
  logRows,
  OtlpShapeError,
  pointRows,
  spanRows,
  UNKNOWN_SERVICE,
  valueOf,
  type AnyValue,
  type KeyValue,
  type LogRow,
  type LogsExport,
  type MetricsExport,
  type Nanos,
  type OtlpExemplar,
  type OtlpHistogramPoint,
  type OtlpLogRecord,
  type OtlpMetric,
  type OtlpNumberPoint,
  type OtlpResource,
  type OtlpScope,
  type OtlpSpan,
  type OtlpSpanEvent,
  type OtlpSpanLink,
  type PointRow,
  type ResourceRow,
  type RowContext,
  type ScopeRow,
  type SpanLinkRow,
  type SpanRow,
  type TracesExport,
  type Value,
} from "./otlp.ts";
export * from "./profile-otlp.ts";
export * from "./profiles.ts";
export * from "./query.ts";
export * from "./pages.ts";
export * from "./links.ts";
export * from "./logql.ts";
export * from "./promql.ts";
export { MAX_RESOURCE_LABELS, resourceLabelProblems, resourceLabelsOf } from "./resource-labels.ts";
export * from "./traceql.ts";
export * from "./retention.ts";
export * from "./slo.ts";
export * from "./slo-crossing.ts";
export * from "./served.ts";
export * from "./shape.ts";
export * from "./service-graph.ts";
export * from "./junctions.ts";
export * from "./shape-ratchet.ts";
export * from "./shape-check.ts";
// Not `newestRetirements`: it is a helper of the check.
export {
  MAX_RETIRE_REASON_LENGTH,
  MAX_RETIRE_SERVICE_LENGTH,
  retireShapeService,
  shapeRetirementProblems,
  shapeRetirements,
  type ShapeRetirement,
  type ShapeRetirementInput,
} from "./shape-retire.ts";
export * from "./shape-floor.ts";
export * from "./signal-limits.ts";
export * from "./store.ts";

const s = (value: number) => ({ value, unit: "s" });
const count = (value: number) => ({ value, unit: "count" });

/**
 * These are the profiles of the shutdown, by name. `local` is for the computer of a developer.
 * `pod` is for a pod of Kubernetes with a grace of 30 s and no preStop hook. Make `grace` equal to
 * the `terminationGracePeriodSeconds` of the pod.
 */
export const PROFILES: Readonly<Record<string, Profile>> = {
  local: localDev,
  pod: kubernetes({ grace: s(30), preStop: s(0) }),
};

/**
 * This function tells if an OTLP endpoint is the receiver of this sink. A sink that exports its own spans to itself
 * makes new spans at each export, without an end.
 */
export const isOwnEndpoint = (endpoint: string | undefined, port: number): boolean => {
  if (endpoint === undefined || endpoint === "") return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  const local = ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(url.hostname);
  const target = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return local && target === port;
};

/** The most deletes of one iteration of the retention worker. Each delete is one transaction of at most 5000 rows. */
export const PRUNE_BATCHES = 20;

/**
 * The time budget of one iteration of the retention worker, in milliseconds. The store is synchronous, so the intake
 * stops for the time of each iteration. Between two iterations, the worker gives the event loop a turn.
 */
export const PRUNE_BUDGET_MS = 50;

/** These are the options of the service. */
/** The diagnostics of the sink: log records with the trace context, through otel-ts */
const log = diagnostics("@mark1russell7/otel-sink");

/** The default of `onAlertError`: an error record in the log, with the trace context of the failed tick */
export const defaultAlertError = (error: unknown, failures: number): void => {
  log.error("the alerting worker failed: the next evaluation of the rules tries again after its backoff", error, { "otel_sink.alert.failures": failures });
};

export interface Options {
  /** This number is the port of the API. */
  readonly port: number;
  /** This number is the port of the probes: `/startup`, `/readiness`, `/liveness` and `/report`. */
  readonly probePort: number;
  /** This profile gives the phases of the shutdown and the effect of a second signal. */
  readonly profile: Profile;
  /** This path is the SQLite file of the store, or `:memory:`. */
  readonly path: string;
  /** These rules give the age and the size of each signal. The default is `DEFAULT_RETENTION`. */
  readonly rules?: RetentionRules | undefined;
  /** This number is the upper limit of the sum of the sizes of the rules, in bytes. The default is `HARD_LIMIT_BYTES`, 1 GiB. */
  readonly limitBytes?: number | undefined;
  /**
   * These resource attributes are labels of each PromQL series (the option `resourceLabels` of `openStore`). With
   * `["host.name"]`, two computers with the same service have two series. The default is none.
   */
  readonly resourceLabels?: readonly string[] | undefined;
  /** These SLOs give the answer of `GET /api/slo`. Each window must fit in the age of its records in the store. The default is no SLO. */
  readonly slos?: readonly Slo[] | undefined;
  /**
   * These alert rules, contact points, policies and silences give the alerting worker and the answer of `GET /api/alerts`.
   * The default is no rule and no worker.
   */
  readonly alerting?: AlertingConfig | undefined;
  /** This time is the sleep of the alerting worker between two evaluations of all the rules, in seconds. The default is 60. */
  readonly alertEverySeconds?: number | undefined;
  /**
   * This function gets each notice of an alert instance. A throw, or a delivery that passes `deliveryTimeoutMs` of
   * `alertLimits`, counts as a failed delivery. The default does nothing.
   */
  readonly onNotification?: ((notice: AlertNotification, context: DeliveryContext) => void | Promise<void>) | undefined;
  /** These time limits of the alert engine replace the defaults: the limit of a rule, the budget of a tick and the limit of a delivery. */
  readonly alertLimits?: Pick<AlertEngineOptions, "ruleTimeoutMs" | "tickBudgetMs" | "deliveryTimeoutMs"> | undefined;
  /**
   * This function gets each failure of an evaluation of all the rules, in the context of the span `otel_sink.alert.tick`
   * of that evaluation. The default logs an error record with the trace context through `@mark1russell7/otel-ts/log`.
   * The next evaluation tries again after its backoff.
   */
  readonly onAlertError?: ((error: unknown, failures: number) => void) | undefined;
  /** This time is the sleep of the retention worker between two prunes, in seconds. The default is 60. */
  readonly pruneEverySeconds?: number | undefined;
  /** This time is the budget of one iteration of the retention worker, in milliseconds. The default is `PRUNE_BUDGET_MS`. */
  readonly pruneBudgetMs?: number | undefined;
  /**
   * This value is the place of the checkpoints of the write-ahead log (the option `checkpoints` of `openStore`). The default
   * is `worker`: a worker thread does them, so no commit of a prune holds the intake for the copy and its sync.
   */
  readonly checkpoints?: "commit" | "worker" | undefined;
  /** This function gives the time in milliseconds since the epoch. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** This function gets each failure of a prune. The default does nothing: the next prune tries again after its backoff. */
  readonly onPruneError?: ((error: unknown, failures: number) => void) | undefined;
  /**
   * This time is the sleep of the worker of the check of the shape between two checks, in seconds. The default is 3600.
   * A check keeps a new run only when the newest run is old enough (`ShapeCheckOptions.everyMs`, 24 hours by default).
   */
  readonly shapeCheckEverySeconds?: number | undefined;
  /** These options give the window, the lag and the record of the check of the shape. */
  readonly shapeCheck?: ShapeCheckOptions | undefined;
  /** This function gets each check of the shape that keeps a new run, with the losses of the ratchet. The default does nothing. */
  readonly onShapeCheck?: ((check: ShapeCheck) => void) | undefined;
  /** This function gets each failure of a check of the shape. The default does nothing: the next check tries again after its backoff. */
  readonly onShapeCheckError?: ((error: unknown, failures: number) => void) | undefined;
  /** This gate has the floors of the context keys, the budgets of the series and the limits of the telemetry. It gives the worker of the check and the answer of `GET /api/coverage/floors`. The default is no floor and no worker. */
  readonly coverage?: CoverageGateConfig | undefined;
  /** This time is the sleep of the worker of the check of the coverage between two checks, in seconds. The default is 3600. */
  readonly coverageCheckEverySeconds?: number | undefined;
  /** This function gets each check of the coverage, with its breaks. The default does nothing. */
  readonly onCoverageCheck?: ((check: CoverageCheck) => void) | undefined;
  /** This function gets each failure of a check of the coverage. The default does nothing: the next check tries again after its backoff. */
  readonly onCoverageCheckError?: ((error: unknown, failures: number) => void) | undefined;
  /**
   * This handle writes and removes the discovery file (`discoveryHandle`). It is the first dependency: it connects before
   * the store opens, and it closes after the store closes. The default is no discovery file.
   */
  readonly discovery?: DependencyHandle | undefined;
  /** This record is the answer of `GET /api/health`: the version, the process ID and the start time. */
  readonly identity?: SinkIdentity | undefined;
  /** This hook gives the principal of a write of a note. With no hook, the sink refuses each write of a note with 403. */
  readonly noteWriter?: NoteWriter | undefined;
  /** This hook gives the principal of a write of a silence. With no hook, the sink refuses each write of a silence with 403. */
  readonly silenceWriter?: SilenceWriter | undefined;
  /**
   * This function tells if the baggage of a request is trusted, for example after a token check. The default trusts no
   * request: the span of a request joins the trace of its caller, and the sink drops the baggage.
   */
  readonly trustBaggage?: TrustBaggage | undefined;
}

/**
 * This function declares the one service of the process. It starts nothing. `describe()` gives the
 * declaration as data, and `lint()` examines it. Only the entry (`main.ts`) uses `run()`.
 * The store is a dependency: it opens before the servers start, and it closes after they stop.
 */
export const declare = (options: Options): ServiceBuilder => {
  const now = options.now ?? Date.now;
  const problems = sloProblems(options.slos ?? [], options.rules ?? DEFAULT_RETENTION);
  if (problems.length > 0) throw new RangeError(`the SLOs have problems: ${problems.join("; ")}`);
  const gate = options.coverage;
  const gateProblems = gate === undefined ? [] : coverageGateProblems(gate);
  if (gateProblems.length > 0) throw new RangeError(`the gate of the coverage has problems: ${gateProblems.join("; ")}`);
  let opened: Store | undefined;
  const store = (): Store => {
    if (opened === undefined) throw new Error("the store is not open");
    return opened;
  };
  // The prune of the store, on a loop. A throw is a failure, and the loop waits its backoff. Each iteration does at most
  // PRUNE_BATCHES deletes in the time budget, in a pause of the worker of checkpoints (Store.pruneStep). When the prune
  // is not done, the iteration holds until the worker copied the log of the prune, and it gives "more". The loop then
  // starts the next iteration on a timer of zero. Thus the intake goes on between two parts, no copy and no sync of the
  // worker share the disk with a delete, and each part ends in its bound, before the cap of the drain of each profile.
  const pruneBudgetMs = options.pruneBudgetMs ?? PRUNE_BUDGET_MS;
  if (!(pruneBudgetMs > 0 && Number.isFinite(pruneBudgetMs))) throw new RangeError(`pruneBudgetMs must be a finite number above 0: ${pruneBudgetMs}`);
  const retention = workerLoop(
    {
      worker_sleep: s(options.pruneEverySeconds ?? 60),
      unit_processing_time: s(3),
      retry_base: s(5),
      retry_cap: s(300),
      close_bound: s(0.5),
      concurrency: count(1),
    },
    {
      iteration: async ({ signal }) => {
        const step = await store().pruneStep(now(), { batches: PRUNE_BATCHES, budgetMs: pruneBudgetMs }, { signal });
        return step.pruned.done ? undefined : "more";
      },
      onError: options.onPruneError,
    },
  );
  // The check of the shape of the traces, on a loop. Each check keeps a run only when the newest run is old enough. Thus
  // a restart of the sink does not add a run. A throw is a failure, and the loop waits its backoff.
  const shape = workerLoop(
    {
      worker_sleep: s(options.shapeCheckEverySeconds ?? 3600),
      unit_processing_time: s(3),
      retry_base: s(60),
      retry_cap: s(3600),
      close_bound: s(0.5),
      concurrency: count(1),
    },
    {
      iteration: () => {
        const check = shapeCheck(store().db, now(), options.shapeCheck);
        if (check.run !== null && check.run.readings.length > 0) options.onShapeCheck?.(check);
        return undefined;
      },
      onError: options.onShapeCheckError,
    },
  );
  // The floors of the coverage, on a loop. The newest check stays in memory for the API and for the metrics. A throw is a
  // failure, and the loop waits its backoff: the age of the newest check then grows.
  let lastCoverage: CoverageCheck | null = null;
  // The lags of the exports since the last good check. Each good check starts a new tally, so one slow export breaks a
  // limit one time, not until the next start of the sink.
  let lags = exportLag();
  const coverageLoop =
    gate === undefined
      ? undefined
      : workerLoop(
          {
            worker_sleep: s(options.coverageCheckEverySeconds ?? 3600),
            unit_processing_time: s(3),
            retry_base: s(60),
            retry_cap: s(3600),
            close_bound: s(0.5),
            concurrency: count(1),
          },
          {
            iteration: () => {
              lastCoverage = coverageCheck(store().db, now(), gate, lags.readings());
              lags = exportLag();
              options.onCoverageCheck?.(lastCoverage);
              return undefined;
            },
            onError: options.onCoverageCheckError,
          },
        );
  // The alert rules, on a loop. Each iteration evaluates each rule once, writes each change of a state and each notice to
  // the store as events, and gives each notice to `onNotification`. A throw is a failure, and the loop waits its backoff.
  const alerts: AlertEngine | undefined =
    options.alerting === undefined ? undefined : alertEngine(options.alerting, store, { ...options.alertLimits, onNotification: options.onNotification, slos: options.slos, ...(gate === undefined ? {} : { coverage: () => lastCoverage }) });
  // The context of the span of each failed tick, by its error. Thus the error log of the failure has the trace of the tick.
  const failedIn = new WeakMap<object, Context>();
  const onAlertError = options.onAlertError ?? defaultAlertError;
  const alerting =
    alerts === undefined
      ? undefined
      : workerLoop(
          {
            worker_sleep: s(options.alertEverySeconds ?? 60),
            unit_processing_time: s(3),
            retry_base: s(5),
            retry_cap: s(300),
            close_bound: s(0.5),
            concurrency: count(1),
          },
          {
            iteration: () =>
              trace.getTracer("@mark1russell7/otel-sink").startActiveSpan("otel_sink.alert.tick", async (span) => {
                try {
                  const result = await alerts.tick(now());
                  span.setAttribute("otel_sink.alert.skipped", result.skipped.length);
                  return undefined;
                } catch (error) {
                  span.recordException(error instanceof Error ? error : String(error));
                  span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
                  if (typeof error === "object" && error !== null) failedIn.set(error, context.active());
                  throw error;
                } finally {
                  span.end();
                }
              }),
            onError: (error, failures) => {
              const from = typeof error === "object" && error !== null ? failedIn.get(error) : undefined;
              if (from === undefined) onAlertError(error, failures);
              else context.with(from, () => onAlertError(error, failures));
            },
          },
        );
  const named = service("otel-sink");
  const first = options.discovery === undefined ? named : named.dependency("discovery", { system: null, knobs: {}, operations: {} }, options.discovery);
  const svc = first.dependency(
    "store",
    { system: null, knobs: {}, operations: {} },
    {
      connect: async () => {
        opened = openStore(options.path, {
          rules: options.rules,
          limitBytes: options.limitBytes,
          checkpoints: options.checkpoints ?? "worker",
          resourceLabels: options.resourceLabels,
        });
        await opened.checkpointsReady;
      },
      close: async () => {
        const current = opened;
        opened = undefined;
        current?.close();
        await current?.closed;
      },
    },
  );
  const withApi = attachApi(svc, {
    port: options.port,
    store,
    now,
    slos: options.slos,
    alerts,
    coverage: gate === undefined ? undefined : () => ({ ...gate, last: lastCoverage }),
    onRows: gate?.limits === undefined ? undefined : (rows, nowMs) => lags.note(rows, nowMs),
    identity: options.identity,
    noteWriter: options.noteWriter,
    silenceWriter: options.silenceWriter,
    trustBaggage: options.trustBaggage,
  });
  const withAlerts = alerting === undefined ? withApi : withApi.worker("alerting", alerting.knobs, alerting);
  const withCoverage = coverageLoop === undefined ? withAlerts : withAlerts.worker("coverage-check", coverageLoop.knobs, coverageLoop);
  return (
    withCoverage
      .worker("retention", retention.knobs, retention)
      .worker("shape-check", shape.knobs, shape)
      // The probes have a port of their own. Thus they answer through the whole shutdown.
      .healthServer(probeServer({ port: options.probePort, server_retry_after: s(1) }))
      // The policies apply to the checks of the service. Add a check with `check(check, run)`.
      .readiness({ type: "debounce", interval: s(5), failAfter: 3, recoverAfter: 1 })
      .liveness({ type: "window", failAfter: s(45) })
      .startup(s(30))
      .profile(options.profile)
  );
};
