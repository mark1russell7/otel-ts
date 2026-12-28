import type { MeterProvider } from "@opentelemetry/api";
import type { Resource } from "@opentelemetry/resources";
import {
  LoggerProvider,
  BatchLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import type { ResolvedConfig } from "./types.js";
import {
  createSessionContextLogRecordProcessor,
  createSessionLogRecordProcessor,
  type SessionIdReader,
} from "./session-processors.js";

export function setupLogs(
  resource: Resource,
  config: ResolvedConfig,
  getSessionId: SessionIdReader,
  /** The meter provider that counts the lost log records */
  selfObsMeterProvider: MeterProvider,
): LoggerProvider {
  const exporter = new OTLPLogExporter({
    url: `${config.endpoint}/v1/logs`,
  });

  return new LoggerProvider({
    resource,
    processors: [
      // Before the exporting processor, so every exported record has it
      // session.id and the context keys in one processor. With contextAttributes off, session.id only.
      config.contextAttributes
        ? createSessionContextLogRecordProcessor(getSessionId, config.defaultContext)
        : createSessionLogRecordProcessor(getSessionId),
      new BatchLogRecordProcessor({ exporter, selfObsMeterProvider }),
    ],
  });
}
