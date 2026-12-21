/**
 * The entry `@mark1russell7/otel-ts/semconv`: the names of the OpenTelemetry semantic conventions that the shared
 * libraries put on their spans, for HTTP, RPC, databases, messaging and CloudEvents (docs/CONTEXT-DESIGN.md, section 9).
 *
 * Each library had its own copy of these names, because `@opentelemetry/semantic-conventions` is not a dependency of
 * its published code. This entry is the one copy. It imports nothing, so a library pays only for the strings that it
 * uses. Each constant has the name and the value of the same constant in `@opentelemetry/semantic-conventions`
 * `SEMCONV_VERSION`. A test compares each value with that package, so a change of a name upstream turns CI red.
 *
 * The names under "Development" have the development status in that version: their value can change in a later
 * version of the conventions. The others are stable.
 *
 * @packageDocumentation
 */

/** The version of `@opentelemetry/semantic-conventions` that the values of this entry come from */
export const SEMCONV_VERSION = "1.45.0";

// The error of a failed operation

/** The class of the error of a failed operation: a status code, an error code, or the name of an error class */
export const ATTR_ERROR_TYPE = "error.type";
/** The value of `error.type` when no class is known */
export const ERROR_TYPE_VALUE_OTHER = "_OTHER";

// The server of a client span

/** The host name or the IP address of the server, from the URL of the call */
export const ATTR_SERVER_ADDRESS = "server.address";
/** The port of the server, from the URL of the call, else the default port of its scheme */
export const ATTR_SERVER_PORT = "server.port";

// HTTP

/** The HTTP method in upper case, or `HTTP_REQUEST_METHOD_VALUE_OTHER` for a method that the conventions do not know */
export const ATTR_HTTP_REQUEST_METHOD = "http.request.method";
/** The method as the request sent it, when it is not the value of `http.request.method` */
export const ATTR_HTTP_REQUEST_METHOD_ORIGINAL = "http.request.method_original";
/** The value of `http.request.method` for a method that the conventions do not know */
export const HTTP_REQUEST_METHOD_VALUE_OTHER = "_OTHER";
/** The number of the resend of the request: 1 for the first retry. The first try has no value. */
export const ATTR_HTTP_REQUEST_RESEND_COUNT = "http.request.resend_count";
/** The status code of the HTTP response */
export const ATTR_HTTP_RESPONSE_STATUS_CODE = "http.response.status_code";
/** The route template of a server span, for example `/users/:id` */
export const ATTR_HTTP_ROUTE = "http.route";
/** The full URL of a client call, with no user name and password */
export const ATTR_URL_FULL = "url.full";
/** The path of the URL of a server span */
export const ATTR_URL_PATH = "url.path";
/** The query of the URL of a server span, with no `?` */
export const ATTR_URL_QUERY = "url.query";
/** The scheme of the URL, with no `:`, for example `https` */
export const ATTR_URL_SCHEME = "url.scheme";
/** The template of the path, with few values, for example `/users/{id}`. The route of a page on its metrics. Development. */
export const ATTR_URL_TEMPLATE = "url.template";

// RPC

/** The RPC system, for example `grpc`. A system that the conventions do not define uses its own lower-case name. */
export const ATTR_RPC_SYSTEM_NAME = "rpc.system.name";
/** The fully-qualified name of the method that the call runs */
export const ATTR_RPC_METHOD = "rpc.method";
/** The name of the method as the caller sent it, when it is not the value of `rpc.method` */
export const ATTR_RPC_METHOD_ORIGINAL = "rpc.method_original";
/** The status code of the RPC, as a string */
export const ATTR_RPC_STATUS_CODE = "rpc.status_code";

// Databases

/** The database system, for example `sqlite` (`DB_SYSTEM_NAME_VALUE_SQLITE`) */
export const ATTR_DB_SYSTEM_NAME = "db.system.name";
/** The name of the database, for example the path of an SQLite file or the name of a schema */
export const ATTR_DB_NAMESPACE = "db.namespace";
/** The name of the table or the collection of the operation */
export const ATTR_DB_COLLECTION_NAME = "db.collection.name";
/** The name of the operation, for example `SELECT` */
export const ATTR_DB_OPERATION_NAME = "db.operation.name";
/** The number of the queries of a batch operation, when it is 2 or more */
export const ATTR_DB_OPERATION_BATCH_SIZE = "db.operation.batch.size";
/** A summary of the query of low cardinality, for example `SELECT spans`. It is also the span name. */
export const ATTR_DB_QUERY_SUMMARY = "db.query.summary";
/** The text of the query, with parameter markers and no literal values */
export const ATTR_DB_QUERY_TEXT = "db.query.text";
/** The status code of the database, as a string, for example `SQLITE_BUSY` */
export const ATTR_DB_RESPONSE_STATUS_CODE = "db.response.status_code";
/** The value of `db.system.name` for SQLite. Development. */
export const DB_SYSTEM_NAME_VALUE_SQLITE = "sqlite";

// Messaging: queues, jobs and batches. Development.

/** The messaging system, for example the name of a job queue. Development. */
export const ATTR_MESSAGING_SYSTEM = "messaging.system";
/** The kind of the operation: one of the values `MESSAGING_OPERATION_TYPE_VALUE_*`. Development. */
export const ATTR_MESSAGING_OPERATION_TYPE = "messaging.operation.type";
/** The name of the operation in the messaging system, for example `ack`. Development. */
export const ATTR_MESSAGING_OPERATION_NAME = "messaging.operation.name";
/** The name of the queue or the topic. Development. */
export const ATTR_MESSAGING_DESTINATION_NAME = "messaging.destination.name";
/** The number of the messages of a batch operation. Development. */
export const ATTR_MESSAGING_BATCH_MESSAGE_COUNT = "messaging.batch.message_count";
/** The id of the message, for example the id of a job. Development. */
export const ATTR_MESSAGING_MESSAGE_ID = "messaging.message.id";
/** The operation that makes a message, before it is sent. Development. */
export const MESSAGING_OPERATION_TYPE_VALUE_CREATE = "create";
/** The operation that sends one or more messages to a queue. Development. */
export const MESSAGING_OPERATION_TYPE_VALUE_SEND = "send";
/** The operation that pulls messages from a queue. Development. */
export const MESSAGING_OPERATION_TYPE_VALUE_RECEIVE = "receive";
/** The operation that does the work of one or more messages. Development. */
export const MESSAGING_OPERATION_TYPE_VALUE_PROCESS = "process";
/** The operation that settles a message: an acknowledgement or a rejection. Development. */
export const MESSAGING_OPERATION_TYPE_VALUE_SETTLE = "settle";

// CloudEvents: the attributes of one event. Development.

/** The id of the event, unique for its source. Development. */
export const ATTR_CLOUDEVENTS_EVENT_ID = "cloudevents.event_id";
/** The source of the event: the context in which the event happened. Development. */
export const ATTR_CLOUDEVENTS_EVENT_SOURCE = "cloudevents.event_source";
/** The version of the CloudEvents specification that the event uses, for example `1.0`. Development. */
export const ATTR_CLOUDEVENTS_EVENT_SPEC_VERSION = "cloudevents.event_spec_version";
/** The subject of the event in the context of its source. Development. */
export const ATTR_CLOUDEVENTS_EVENT_SUBJECT = "cloudevents.event_subject";
/** The type of the event, for example `com.example.order.created`. Development. */
export const ATTR_CLOUDEVENTS_EVENT_TYPE = "cloudevents.event_type";
