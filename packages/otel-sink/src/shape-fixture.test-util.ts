/**
 * The fixture of the floor of the shape: the traces of two services, made by the real instrumentation of otel-ts and
 * sent to the store over OTLP/HTTP JSON. The service `shop` gets an order request (`runInIncomingSpan`), calls the
 * service `stock` with `tracedFetch`, and queues a job with `captureLink`. A worker of `shop` then does each job in a
 * linked span (`runInLinkedSpan`) and calls `stock` again. The service `stock` reads each call with
 * `runInIncomingSpan` and makes a child span for its database statement.
 *
 * Thus each trace has a parent across two processes, a child span inside a request, and a link from a job to its
 * request. A change of otel-ts that drops one of these shapes changes the readings of the fixture.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { runInIncomingSpan } from "@mark1russell7/otel-ts/incoming-span";
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import {
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_SYSTEM_NAME,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_ROUTE,
  ATTR_MESSAGING_OPERATION_TYPE,
  ATTR_MESSAGING_SYSTEM,
  DB_SYSTEM_NAME_VALUE_SQLITE,
} from "@mark1russell7/otel-ts/semconv";
import { captureLink, runInLinkedSpan, tracedFetch } from "@mark1russell7/otel-ts/spans";
import { SpanKind, type Tracer } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import type { TracesExport } from "./otlp.ts";
import { spanRows } from "./otlp.ts";
import { type TraceShape, type TraceShapeReading, traceShape, traceShapeReadings } from "./shape.ts";
import { openStore, type Store } from "./store.ts";

/** The count of the orders of the fixture. Each order makes two traces: the request and its job. */
export const FIXTURE_ORDERS = 3;

/** The options of the fixture */
export interface ShapeFixtureOptions {
  /** False: the calls of `shop` send no `traceparent`. A test of the gate uses it as a loss. The default is true. */
  readonly propagate?: boolean;
}

/** The result of the fixture: its store, its shape and its readings. The caller closes the store. */
export interface ShapeFixture {
  readonly store: Store;
  readonly shape: TraceShape;
  readonly readings: TraceShapeReading[];
}

/** This function starts a server of `node:http` on a free port of the loopback interface, and gives its origin. */
const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const close = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

/** This function reads the body of a request as text. */
const bodyOf = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (body += chunk));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });

/** This function gives a tracer provider of one service that sends each span at its end to `endpoint`. */
const providerOf = (service: string, endpoint: string): TracerProvider =>
  new TracerProvider({
    resource: resourceFromAttributes({ "service.name": service }),
    spanProcessors: [new SimpleSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }) })],
  });

/** The handler of the service `stock`: a SERVER span with the remote parent, and a CLIENT span for its statement */
const stockHandler =
  (tracer: Tracer) =>
  (req: IncomingMessage, res: ServerResponse): void => {
    void runInIncomingSpan(
      "POST /reserve",
      req.headers,
      async () => {
        await bodyOf(req);
        tracer.startActiveSpan(
          "UPDATE items",
          { kind: SpanKind.CLIENT, attributes: { [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_SQLITE, [ATTR_DB_OPERATION_NAME]: "UPDATE" } },
          (span) => span.end(),
        );
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("reserved");
      },
      { tracer, attributes: { [ATTR_HTTP_REQUEST_METHOD]: "POST", [ATTR_HTTP_ROUTE]: "/reserve" } },
    );
  };

/**
 * This function makes the traces of the fixture, sends them to a store in memory over OTLP/HTTP JSON, and reads their
 * shape. The spans start at the time of the run, so the window of the shape starts at 0.
 */
export const shapeFixture = async (options: ShapeFixtureOptions = {}): Promise<ShapeFixture> => {
  const store = openStore(":memory:");
  const receiver = createServer((req, res) => {
    void bodyOf(req).then((body) => {
      if (req.url === "/v1/traces") store.insert({ spans: spanRows(JSON.parse(body) as TracesExport) });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  // The context manager and the propagator of otel-ts, as a Node service has them. Its own provider sends no span.
  const nodeContext = startNodeContext({ serviceName: "shape-fixture", env: {} });
  const endpoint = await listen(receiver);
  const shop = providerOf("shop", endpoint);
  const stock = providerOf("stock", endpoint);
  const stockServer = createServer(stockHandler(stock.getTracer("stock")));
  const stockUrl = `${await listen(stockServer)}/reserve`;
  const tracer = shop.getTracer("shop");
  const fetchOptions = { tracer, ...(options.propagate === false ? { propagateTo: () => false } : {}) };
  const reserve = async (): Promise<void> => {
    const response = await tracedFetch(stockUrl, { method: "POST", body: "{}" }, fetchOptions);
    await response.text();
  };
  try {
    const queue: (string | undefined)[] = [];
    for (let order = 0; order < FIXTURE_ORDERS; order++) {
      await runInIncomingSpan(
        "GET /order",
        {},
        async () => {
          await reserve();
          queue.push(captureLink());
        },
        { tracer, attributes: { [ATTR_HTTP_REQUEST_METHOD]: "GET", [ATTR_HTTP_ROUTE]: "/order" } },
      );
    }
    for (const link of queue) {
      await runInLinkedSpan("process orders", [link], reserve, {
        tracer,
        kind: SpanKind.CONSUMER,
        attributes: { [ATTR_MESSAGING_SYSTEM]: "fixture", [ATTR_MESSAGING_OPERATION_TYPE]: "process" },
      });
    }
    await Promise.all([shop.forceFlush(), stock.forceFlush()]);
  } finally {
    await Promise.all([shop.shutdown(), stock.shutdown()]);
    await close(stockServer);
    await close(receiver);
    await nodeContext.shutdown();
  }
  const shape = traceShape(store.db, { sinceMs: 0, limit: 50 });
  return { store, shape, readings: traceShapeReadings(shape) };
};
