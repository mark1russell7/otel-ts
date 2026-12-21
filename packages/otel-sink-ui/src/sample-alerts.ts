/**
 * The sample answers of the alerts tab: the route `alerts` with three rules (one firing and silenced, one pending, one
 * normal), and the route `events` with the state history of the rules.
 */
import type { SinkParams } from "./model.ts";
import { numberParam } from "./sample-parts.ts";

const MIN = 60_000;

/** This function gives the sample answer of the route `alerts` at the time `nowMs`. */
export const sampleAlerts = (nowMs: number): unknown => {
  const rule = (id: string, title: string, text: string, op: string, threshold: number, pendingMs: number, severity: string) => ({
    id,
    title,
    query: { language: "promql", text, rangeMs: 5 * MIN, stepMs: MIN },
    condition: { op, threshold },
    pendingMs,
    labels: { team: "core" },
    severity,
  });
  const instance = (alertname: string, service: string, state: string, sinceMs: number, value: number, silencedBy: string[] = []) => ({
    instance: `${alertname}-${service}`,
    labels: { alertname, service, team: "core" },
    state,
    sinceMs,
    activeMs: state === "normal" ? null : sinceMs,
    value,
    silencedBy,
    contactPoints: ["phone"],
  });
  return {
    rules: [
      {
        rule: rule("checkout-errors", "Errors of checkout", 'sum(rate(http_server_errors{service="checkout"}[5m]))', ">", 0.5, 2 * MIN, "severe"),
        evaluatedMs: nowMs - 20_000,
        durationMs: 4,
        instances: [instance("checkout-errors", "checkout", "alerting", nowMs - 14 * MIN, 1.8, ["deploy"])],
      },
      {
        rule: rule("queue-deep", "The queue is deep", "max by (service) (queue_depth)", ">", 100, 5 * MIN, "moderate"),
        evaluatedMs: nowMs - 20_000,
        durationMs: 3,
        instances: [instance("queue-deep", "gateway", "pending", nowMs - 2 * MIN, 140), instance("queue-deep", "inventory", "normal", nowMs - 50 * MIN, 12)],
      },
      { rule: rule("slow-search", "Search is slow", 'histogram_quantile(0.95, search_duration{service="search"})', ">", 2, 0, "minor"), evaluatedMs: nowMs - 20_000, durationMs: 2, instances: [] },
    ],
    silences: [{ id: "deploy", matchers: [{ label: "service", op: "=", value: "checkout" }], startsMs: nowMs - 30 * MIN, endsMs: nowMs + 30 * MIN, comment: "the deploy of checkout", active: true }],
    contactPoints: [{ name: "phone", kind: "ntfy" }],
    policy: { contactPoint: "phone" },
  };
};

/** This function gives the sample state history: the events of the name `otel_sink.alert.state` in the window of the parameters. */
export const sampleAlertEvents = (nowMs: number, params: SinkParams): unknown[] => {
  if (params["name"] !== "otel_sink.alert.state") return [];
  const since = numberParam(params, "since") ?? nowMs - 3_600_000;
  const until = numberParam(params, "until") ?? nowMs;
  const change = (ago: number, rule: string, service: string, previous: string, state: string, value: number) => ({
    timeMs: nowMs - ago,
    service: "otel-sink",
    eventName: "otel_sink.alert.state",
    body: `${rule}: ${previous} to ${state}`,
    attributes: { "otel_sink.alert.rule": rule, "otel_sink.alert.instance": `${rule}-${service}`, "otel_sink.alert.previous": previous, "otel_sink.alert.state": state, "otel_sink.alert.value": value },
  });
  return [
    change(2 * MIN, "queue-deep", "gateway", "normal", "pending", 140),
    change(14 * MIN, "checkout-errors", "checkout", "pending", "alerting", 1.8),
    change(16 * MIN, "checkout-errors", "checkout", "normal", "pending", 0.9),
    change(50 * MIN, "queue-deep", "inventory", "alerting", "normal", 12),
  ].filter((event) => event.timeMs >= since && event.timeMs <= until);
};
