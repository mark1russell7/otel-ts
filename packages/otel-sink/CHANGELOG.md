# Changelog

## 0.1.4

### Patch Changes

- 056145b: otel-sink takes `@mark1russell7/otel-ts` from the workspace (`workspace:^`). The published manifest keeps a caret range on the version of otel-ts of the same release.
- b2ef0d1: The sink keeps the event name of each log record. `GET /api/events?name=<name>` gives the events of one name or of a prefix, and `distinct=<attribute key>` gives the newest event of each value of that key.
  
  The retention rules take event rules (`events`): each rule keeps the events of its pattern with its own age and size. The file of `SINK_RETENTION` gives the rules as JSON, and `retentionOf()` reads them. A prune starts at the rule where the last prune stopped.
- 43695bc: The build uses TypeScript 7. The source maps of the shipped files change. The JavaScript and the type files do not change.
- Updated dependencies [8d307ad]
- Updated dependencies [9e2a59c]
- Updated dependencies [6ec1868]
- Updated dependencies [0e9ab10]
- Updated dependencies [43695bc]
  - @mark1russell7/otel-ts@0.12.1

## 0.1.3

### Added

- The command `otel-sink service install | uninstall | start | stop | status`. It makes the sink a user service that starts at logon, through `@mark1russell7/service/host`. On Windows it is a task of Task Scheduler, and on Linux a unit of systemd. `--env-file` gives the settings of the sink to the service.
- A command that is not known exits with the code 2 and the usage. Before, the sink started and did not read the words.

## 0.1.2

### Changed

- The OTLP/HTTP receiver and the checks of the query parameters go through the request tracking of the service, as the queries do. Thus the drain of a shutdown waits for each export. Before the start of the server, an export gets a 503 that the sender can send again.
- A refusal (400, 413 or 415) is a reply of the route with its status, and the request tracking records it as done, not as a failure.

### Added

- `RECEIVER_ROUTES`: the three routes of the receiver, on the controller `receiver`.

## 0.1.1

### Fixed

- Version 0.1.0 has no `dist` folder, so its entry points and the command `otel-sink` do not work. The build of the repository did not start the build of this package. Use 0.1.1 or later.

## 0.1.0

### Added

- The first release. `@mark1russell7/otel-sink` is an OTLP/HTTP receiver for one computer with no collector. It keeps spans, logs and metric points in one SQLite file.
- The receiver: `POST /v1/traces`, `/v1/logs` and `/v1/metrics` take OTLP JSON, with gzip or without it. A protobuf body gets 415, a body larger than 8 MiB gets 413, and a body that is not OTLP gets 400.
- The retention rules (`RetentionRules`): a maximum age and a maximum size for each signal, and a hard limit of 1 GiB on the sum. The store caps a signal at each write, and a worker prunes in bounded parts.
- The queries: `GET /api/slowest`, `/api/errors`, `/api/trace`, `/api/services` and `/api/stats`.
- The command `otel-sink`, with the environment variables `PORT`, `PROBE_PORT`, `SERVICE_PROFILE` and `SINK_DB`. It refuses to start when its own OTLP endpoint is its receiver.
- The plain functions `openStore`, `spanRows`, `logRows`, `pointRows`, `slowest`, `errors`, `trace` and `services`, and `declare(options)` for the service.
