/**
 * The telemetry of a request of the sink: one SERVER span in the trace of the caller, and the histogram
 * `http.server.request.duration`. The names are the names of the semantic conventions for HTTP. The queries of the
 * store and the log records of a request then belong to the trace of the page or of the service that asked.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { runInIncomingSpan } from "@mark1russell7/otel-ts/incoming-span";
import { errorType } from "@mark1russell7/otel-ts/error-kind";
import { ATTR_ERROR_TYPE, ATTR_HTTP_REQUEST_METHOD, ATTR_HTTP_RESPONSE_STATUS_CODE, ATTR_HTTP_ROUTE, ATTR_URL_PATH, ATTR_URL_SCHEME } from "@mark1russell7/otel-ts/semconv";
import { pathOf } from "@mark1russell7/service/http";
import { metrics, SpanStatusCode, trace, type Attributes, type Histogram, type Meter } from "@opentelemetry/api";

/** The name of the histogram of the durations of the requests, in seconds, by route and status */
export const REQUEST_DURATION_METRIC = "http.server.request.duration";

/**
 * This function tells if the baggage of a request is trusted, for example after a token check. The default trusts no
 * request: each request joins the trace of its caller, and the sink drops its baggage.
 */
export type TrustBaggage = (req: IncomingMessage) => boolean;

const SCOPE = "@mark1russell7/otel-sink";

/** The bounds of the buckets, in seconds: the advice of the semantic conventions for `http.server.request.duration` */
const BOUNDS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];

/** One histogram for each meter: the program can set its meter provider after the import of this module. */
const histograms = new WeakMap<Meter, Histogram>();
const durations = (): Histogram => {
  const meter = metrics.getMeter(SCOPE);
  const known = histograms.get(meter);
  if (known !== undefined) return known;
  const made = meter.createHistogram(REQUEST_DURATION_METRIC, { description: "The duration of the requests of the sink", unit: "s", advice: { explicitBucketBoundaries: BOUNDS } });
  histograms.set(meter, made);
  return made;
};

/** The template of the path in the name of a route, for example `/api/logs` of `GET /api/logs` */
const templateOf = (route: string): string => route.slice(route.indexOf(" ") + 1);

/**
 * This function runs the work of one request and records its duration with the route and the status. A throw counts as
 * a status of 500, because the transport answers 500 to it, and it passes through. The function starts no span. The
 * receiver of the exports uses it: with a span for each export, a program that exports to its own sink has no end.
 */
export const measured = async <Reply extends { readonly status: number }>(route: string, req: IncomingMessage, work: () => Promise<Reply>): Promise<Reply> => {
  const start = performance.now();
  const record = (status: number, error?: string): void => {
    const result: Attributes = { [ATTR_HTTP_RESPONSE_STATUS_CODE]: status, ...(error === undefined ? {} : { [ATTR_ERROR_TYPE]: error }) };
    trace.getActiveSpan()?.setAttributes(result);
    durations().record((performance.now() - start) / 1000, { [ATTR_HTTP_REQUEST_METHOD]: req.method ?? "GET", [ATTR_HTTP_ROUTE]: templateOf(route), [ATTR_URL_SCHEME]: "http", ...result });
  };
  try {
    const reply = await work();
    record(reply.status, reply.status >= 500 ? String(reply.status) : undefined);
    return reply;
  } catch (error) {
    record(500, errorType(error));
    throw error;
  }
};

/**
 * This function runs the work of one request in a SERVER span with the name `route`, for example `GET /api/logs`. The
 * span continues the trace of the `traceparent` header. It takes the baggage only with `trust`. A reply with a status
 * of 500 or more, or a throw, sets the status ERROR and `error.type`. A status of 4xx is an error of the caller, so the
 * span keeps its status. The function also records the duration, as `measured` does.
 *
 * The sink is the edge of the request. Thus each span and each log record of the request has a `request.id` and the
 * `client.address`. The values of a trusted caller win. The histogram has neither.
 */
export const served = <Reply extends { readonly status: number }>(route: string, req: IncomingMessage, work: () => Promise<Reply>, trust?: TrustBaggage): Promise<Reply> =>
  runInIncomingSpan(
    route,
    req.headers,
    async () => {
      const reply = await measured(route, req, work);
      if (reply.status >= 500) trace.getActiveSpan()?.setStatus({ code: SpanStatusCode.ERROR });
      return reply;
    },
    {
      tracer: trace.getTracer(SCOPE),
      trust: trust?.(req) === true ? "all" : "trace",
      edgeValues: { "request.id": randomUUID(), "client.address": req.socket.remoteAddress },
      attributes: { [ATTR_HTTP_REQUEST_METHOD]: req.method ?? "GET", [ATTR_HTTP_ROUTE]: templateOf(route), [ATTR_URL_PATH]: pathOf(req.url), [ATTR_URL_SCHEME]: "http" },
    },
  );
