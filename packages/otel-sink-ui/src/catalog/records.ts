/**
 * The component records of the views, for the entry `/catalog` of `@mark1russell7/splay`. A record is plain data: it
 * holds no function. Each view has one record. The host serves the bundle of this package, the file
 * `dist/bundle/otel-sink-ui.js`, below `/shared/otel-sink-ui/`. A host with a different address changes `module.href`.
 *
 * A view takes no rows. It reads its data through the query function of the host, which the host gives to the mount.
 * This module has no import of React or of the Grafana packages: only the module that a record names loads them.
 */
import { TAB_IDS, type TabId } from "../model.ts";


/** The component record of the logs view: the log records of a service, with the log volume and the LogQL mode. */
export const SINK_LOGS_RECORD = {
  id: "sink.logs",
  version: "1.0.0",
  kind: "table",
  places: ["page"],
  title: "Logs",
  hint: "The log records of one service in a time range, with the log volume by severity. A query in LogQL narrows them.",
  icon: ["M4 6h16", "M4 10h12", "M4 14h16", "M4 18h9"],
  layer: "telemetry",
  order: 300,
  accepts: [],
  props: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", minLength: 1, description: "The name of the view for a person who does not see it. It is also the title." },
      service: { type: "string", minLength: 1, description: "The service whose telemetry the view shows. The default is all services." },
      range: { enum: ["5m", "15m", "30m", "1h", "3h", "6h", "12h", "24h", "2d", "7d", "30d"], description: "The time range, counted back from now. The default is 1h." },
      from: { type: "integer", minimum: 0, description: "The start of an absolute range, in milliseconds since the epoch. It needs `to`." },
      to: { type: "integer", minimum: 0, description: "The end of an absolute range, in milliseconds since the epoch. It needs `from`." },
      logql: { type: "string", minLength: 1, description: "The LogQL query. With it, the view opens in its LogQL mode and runs it." },
    },
    dependentRequired: { from: ["to"], to: ["from"] },
  },
  actions: [
    {
      event: "pick",
      payload: {
        type: "object",
        additionalProperties: false,
        required: ["traceId", "spanId", "from", "to"],
        properties: {
          traceId: { type: ["string", "null"], description: "The id of the picked trace, or null." },
          spanId: { type: ["string", "null"], description: "The id of the picked span, or null." },
          from: { type: ["integer", "null"], description: "The start of the picked time range, in milliseconds since the epoch, or null." },
          to: { type: ["integer", "null"], description: "The end of the picked time range, in milliseconds since the epoch, or null." },
        },
      },
      says: "A person opened the trace or the span of a log record, or chose a time range, for example with a drag over the log volume.",
    },
  ],
  module: { href: "/shared/otel-sink-ui/otel-sink-ui.js", export: "mountSinkLogs" },
  fits: [
    { words: ["log", "logs", "message", "messages", "logql"], weight: 3 },
    { words: ["record", "records", "error", "errors", "warning", "output"], weight: 2 },
  ],
  preview: { props: { label: "The logs of the API", service: "api", range: "1h" } },
  tests: {
    fit: [
      { props: {} },
      { props: { service: "api", range: "6h", logql: '{service="api"}' } },
      { props: { from: 1_700_000_000_000, to: 1_700_003_600_000 } },
    ],
    misfit: [
      { props: { range: "2h" }, field: "/props/range" },
      { props: { service: "" }, field: "/props/service" },
      { props: { logql: "" }, field: "/props/logql" },
      { props: { from: -1, to: 5 }, field: "/props/from" },
      { props: { from: 1_700_000_000_000 }, field: "/props/to" },
      { props: { promql: "up" }, field: "/props/promql" },
      { props: {}, rows: { rows: [] }, field: "/rows" },
    ],
  },
} as const;

/** The component record of the traces view: the search of the traces and the waterfall of one trace. */
export const SINK_TRACES_RECORD = {
  id: "sink.traces",
  version: "1.0.0",
  kind: "diagram",
  places: ["page"],
  title: "Traces",
  hint: "The traces of one service in a time range, and the waterfall of the spans of one trace. A query in TraceQL narrows them.",
  icon: ["M4 5h10", "M7 10h12", "M7 15h6", "M10 20h9"],
  layer: "telemetry",
  order: 310,
  accepts: [],
  props: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", minLength: 1, description: "The name of the view for a person who does not see it. It is also the title." },
      service: { type: "string", minLength: 1, description: "The service whose telemetry the view shows. The default is all services." },
      range: { enum: ["5m", "15m", "30m", "1h", "3h", "6h", "12h", "24h", "2d", "7d", "30d"], description: "The time range, counted back from now. The default is 1h." },
      from: { type: "integer", minimum: 0, description: "The start of an absolute range, in milliseconds since the epoch. It needs `to`." },
      to: { type: "integer", minimum: 0, description: "The end of an absolute range, in milliseconds since the epoch. It needs `from`." },
      traceql: { type: "string", minLength: 1, description: "The TraceQL query. With it, the view opens the saved view TraceQL and runs it." },
      saved: { enum: ["search", "traceql", "shape", "coverage", "service-graph"], description: "The saved view: the search, the TraceQL view, the shape of the traces, the coverage of the context or the service graph." },
      trace: { type: "string", pattern: "^[0-9a-fA-F]{32}$", description: "The trace that the view opens, with 32 hexadecimal digits. Another block can set it from its event pick." },
      span: { type: "string", pattern: "^[0-9a-fA-F]{16}$", description: "The span of that trace whose details are open, with 16 hexadecimal digits." },
    },
    dependentRequired: { from: ["to"], to: ["from"], span: ["trace"] },
  },
  actions: [
    {
      event: "pick",
      payload: {
        type: "object",
        additionalProperties: false,
        required: ["traceId", "spanId", "from", "to"],
        properties: {
          traceId: { type: ["string", "null"], description: "The id of the picked trace, or null." },
          spanId: { type: ["string", "null"], description: "The id of the picked span, or null." },
          from: { type: ["integer", "null"], description: "The start of the picked time range, in milliseconds since the epoch, or null." },
          to: { type: ["integer", "null"], description: "The end of the picked time range, in milliseconds since the epoch, or null." },
        },
      },
      says: "A person opened a trace or a span, or chose a time range.",
    },
  ],
  module: { href: "/shared/otel-sink-ui/otel-sink-ui.js", export: "mountSinkTraces" },
  fits: [
    { words: ["trace", "traces", "span", "spans", "waterfall", "traceql"], weight: 3 },
    { words: ["latency", "slow", "request", "requests", "duration", "distributed"], weight: 2 },
  ],
  preview: { props: { label: "The slow traces of the API", service: "api", range: "6h" } },
  tests: {
    fit: [
      { props: {} },
      { props: { service: "api", saved: "traceql", traceql: "{ status = error }" } },
      { props: { trace: "0af7651916cd43dd8448eb211c80319c", span: "b7ad6b7169203331" } },
    ],
    misfit: [
      { props: { saved: "list" }, field: "/props/saved" },
      { props: { trace: "abc" }, field: "/props/trace" },
      { props: { trace: "0af7651916cd43dd8448eb211c80319c", span: "xyz" }, field: "/props/span" },
      { props: { span: "b7ad6b7169203331" }, field: "/props/trace" },
      { props: { range: "45m" }, field: "/props/range" },
      { props: { logql: "{}" }, field: "/props/logql" },
    ],
  },
} as const;

/** The component record of the metrics view: the metric names and the series of a PromQL query. */
export const SINK_METRICS_RECORD = {
  id: "sink.metrics",
  version: "1.0.0",
  kind: "chart",
  places: ["page"],
  title: "Metrics",
  hint: "The metrics of one service in a time range, as lines on one chart. A PromQL query picks the series.",
  icon: ["M4 19V5", "M4 19h16", "M7 15l4-5 3 3 5-7"],
  layer: "telemetry",
  order: 320,
  accepts: [],
  props: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", minLength: 1, description: "The name of the view for a person who does not see it. It is also the title." },
      service: { type: "string", minLength: 1, description: "The service whose telemetry the view shows. The default is all services." },
      range: { enum: ["5m", "15m", "30m", "1h", "3h", "6h", "12h", "24h", "2d", "7d", "30d"], description: "The time range, counted back from now. The default is 1h." },
      from: { type: "integer", minimum: 0, description: "The start of an absolute range, in milliseconds since the epoch. It needs `to`." },
      to: { type: "integer", minimum: 0, description: "The end of an absolute range, in milliseconds since the epoch. It needs `from`." },
      promql: { type: "string", minLength: 1, description: "The PromQL query that the view runs first." },
    },
    dependentRequired: { from: ["to"], to: ["from"] },
  },
  actions: [
    {
      event: "pick",
      payload: {
        type: "object",
        additionalProperties: false,
        required: ["traceId", "spanId", "from", "to"],
        properties: {
          traceId: { type: ["string", "null"], description: "The id of the picked trace, or null." },
          spanId: { type: ["string", "null"], description: "The id of the picked span, or null." },
          from: { type: ["integer", "null"], description: "The start of the picked time range, in milliseconds since the epoch, or null." },
          to: { type: ["integer", "null"], description: "The end of the picked time range, in milliseconds since the epoch, or null." },
        },
      },
      says: "A person chose a time range, for example with a drag over the chart, or opened the trace of an exemplar.",
    },
  ],
  module: { href: "/shared/otel-sink-ui/otel-sink-ui.js", export: "mountSinkMetrics" },
  fits: [
    { words: ["metric", "metrics", "promql", "series", "rate"], weight: 3 },
    { words: ["memory", "cpu", "count", "gauge", "histogram", "eventloop"], weight: 2 },
  ],
  preview: { props: { label: "The event loop delay of the API", service: "api", promql: "max by (service) (nodejs_eventloop_delay_max)" } },
  tests: {
    fit: [{ props: {} }, { props: { promql: "up", range: "15m", service: "api" } }],
    misfit: [
      { props: { promql: "" }, field: "/props/promql" },
      { props: { range: "1d" }, field: "/props/range" },
      { props: { to: 5 }, field: "/props/from" },
      { props: { trace: "0af7651916cd43dd8448eb211c80319c" }, field: "/props/trace" },
    ],
  },
} as const;

/** The component record of the profiles view: the flame graph of the CPU profiles or of the heap profiles. */
export const SINK_PROFILES_RECORD = {
  id: "sink.profiles",
  version: "1.0.0",
  kind: "chart",
  places: ["page"],
  title: "Profiles",
  hint: "The flame graph of one service in a time range: the CPU, the allocations or the heap in use. The width of a function is its total value.",
  icon: ["M4 19h16", "M5 15h14", "M8 11h8", "M10 7h4"],
  layer: "telemetry",
  order: 330,
  accepts: [],
  props: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", minLength: 1, description: "The name of the view for a person who does not see it. It is also the title." },
      service: { type: "string", minLength: 1, description: "The service whose telemetry the view shows. The default is all services." },
      range: { enum: ["5m", "15m", "30m", "1h", "3h", "6h", "12h", "24h", "2d", "7d", "30d"], description: "The time range, counted back from now. The default is 1h." },
      from: { type: "integer", minimum: 0, description: "The start of an absolute range, in milliseconds since the epoch. It needs `to`." },
      to: { type: "integer", minimum: 0, description: "The end of an absolute range, in milliseconds since the epoch. It needs `from`." },
      profile: { enum: ["cpu", "alloc", "inuse"], description: "The kind of profile that the view opens first: `cpu` for the time on the processor, `alloc` for the allocated bytes, or `inuse` for the bytes alive. The default is cpu." },
    },
    dependentRequired: { from: ["to"], to: ["from"] },
  },
  actions: [
    {
      event: "pick",
      payload: {
        type: "object",
        additionalProperties: false,
        required: ["traceId", "spanId", "from", "to"],
        properties: {
          traceId: { type: ["string", "null"], description: "The id of the picked trace, or null." },
          spanId: { type: ["string", "null"], description: "The id of the picked span, or null." },
          from: { type: ["integer", "null"], description: "The start of the picked time range, in milliseconds since the epoch, or null." },
          to: { type: ["integer", "null"], description: "The end of the picked time range, in milliseconds since the epoch, or null." },
        },
      },
      says: "A person chose a time range.",
    },
  ],
  module: { href: "/shared/otel-sink-ui/otel-sink-ui.js", export: "mountSinkProfiles" },
  fits: [
    { words: ["profile", "profiles", "flame", "flamegraph", "hot"], weight: 3 },
    { words: ["cpu", "heap", "allocation", "allocations", "function", "functions", "stack", "sample"], weight: 2 },
  ],
  preview: { props: { label: "The CPU of the API", service: "api", range: "1h" } },
  tests: {
    fit: [{ props: {} }, { props: { service: "api", range: "24h" } }, { props: { service: "api", profile: "alloc" } }],
    misfit: [
      { props: { profile: "goroutine" }, field: "/props/profile" },
      { props: { range: "forever" }, field: "/props/range" },
      { props: { service: "" }, field: "/props/service" },
      { props: { promql: "up" }, field: "/props/promql" },
    ],
  },
} as const;

/** The component record of the alerts view: the alert rules with the state of each instance, and the state history. */
export const SINK_ALERTS_RECORD = {
  id: "sink.alerts",
  version: "1.0.0",
  kind: "table",
  places: ["page"],
  title: "Alerts",
  hint: "The alert rules of the sink with the state of each instance, the firing rules first. It also has the silences and the state history of a time range.",
  icon: ["M6 17h12", "M8 17v-6a4 4 0 0 1 8 0v6", "M12 5V3", "M11 20h2"],
  layer: "telemetry",
  order: 340,
  accepts: [],
  props: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", minLength: 1, description: "The name of the view for a person who does not see it. It is also the title." },
      range: { enum: ["5m", "15m", "30m", "1h", "3h", "6h", "12h", "24h", "2d", "7d", "30d"], description: "The time range of the state history, counted back from now. The default is 1h." },
      from: { type: "integer", minimum: 0, description: "The start of an absolute range, in milliseconds since the epoch. It needs `to`." },
      to: { type: "integer", minimum: 0, description: "The end of an absolute range, in milliseconds since the epoch. It needs `from`." },
    },
    dependentRequired: { from: ["to"], to: ["from"] },
  },
  actions: [
    {
      event: "pick",
      payload: {
        type: "object",
        additionalProperties: false,
        required: ["traceId", "spanId", "from", "to"],
        properties: {
          traceId: { type: ["string", "null"], description: "The id of the picked trace, or null." },
          spanId: { type: ["string", "null"], description: "The id of the picked span, or null." },
          from: { type: ["integer", "null"], description: "The start of the picked time range, in milliseconds since the epoch, or null." },
          to: { type: ["integer", "null"], description: "The end of the picked time range, in milliseconds since the epoch, or null." },
        },
      },
      says: "A person chose a time range.",
    },
  ],
  module: { href: "/shared/otel-sink-ui/otel-sink-ui.js", export: "mountSinkAlerts" },
  fits: [
    { words: ["alert", "alerts", "firing", "silence", "silences"], weight: 3 },
    { words: ["rule", "rules", "threshold", "pending", "incident"], weight: 2 },
  ],
  preview: { props: { label: "The alerts of the sink", range: "6h" } },
  tests: {
    fit: [{ props: {} }, { props: { range: "24h" } }, { props: { from: 1_700_000_000_000, to: 1_700_003_600_000 } }],
    misfit: [
      { props: { range: "forever" }, field: "/props/range" },
      { props: { service: "api" }, field: "/props/service" },
      { props: { to: 5 }, field: "/props/from" },
    ],
  },
} as const;

/** A component record of a view. */
export type SinkRecord = typeof SINK_LOGS_RECORD | typeof SINK_TRACES_RECORD | typeof SINK_METRICS_RECORD | typeof SINK_PROFILES_RECORD | typeof SINK_ALERTS_RECORD;

/** The component record of each view, by the id of the view. A new tab of the page needs a record here: the type checks it. */
export const SINK_RECORD_OF: { readonly [V in TabId]: SinkRecord } = {
  logs: SINK_LOGS_RECORD,
  traces: SINK_TRACES_RECORD,
  metrics: SINK_METRICS_RECORD,
  profiles: SINK_PROFILES_RECORD,
  alerts: SINK_ALERTS_RECORD,
};

/** The component records of the views, in the order of the tab bar. */
export const SINK_RECORDS: readonly SinkRecord[] = TAB_IDS.map((view) => SINK_RECORD_OF[view]);
