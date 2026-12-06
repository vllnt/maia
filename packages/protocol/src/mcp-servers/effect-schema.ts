import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

export const MCP_SERVER_SCHEMA_VERSION = "maia.mcp-server/v1";
export const MCP_SERVER_AGGREGATE_TYPE = "mcp_server";
/** The most servers one Node registers, and so the most one list returns. */
export const MAX_MCP_SERVERS = 32;
/** The most servers one Agent or Session selects. */
export const MAX_SESSION_MCP_SERVERS = 8;
export const MAX_MCP_SERVER_ARGS = 32;
export const MAX_MCP_SERVER_ARG_LENGTH = 1024;
export const MAX_MCP_SERVER_COMMAND_LENGTH = 1024;
export const MAX_MCP_SERVER_URL_LENGTH = 2048;

const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));

/**
 * A server's name: a lower-case letter, then up to 31 lower-case letters,
 * digits, `_` or `-`. Maia keeps every name that starts with `maia` (its own
 * worker server is `maia_worker`), and a harness sees the server as
 * `maia_mcp_<name>`, so it never meets a server the person configured.
 */
export const mcpServerNameEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_-]{0,31}$/u),
  Schema.makeFilter((value) => !value.startsWith("maia"), {
    expected: "a name that does not start with maia",
  }),
);

/** Text without control characters, so an argument stays one line. */
const hasNoControl = (value: string): boolean => !hasControlCharacter(value);

/** A stdio server's executable: an absolute path, one printable line. */
const commandPath = Schema.String.check(
  Schema.isBetweenLength(2, MAX_MCP_SERVER_COMMAND_LENGTH),
  Schema.isPattern(/^\//u),
  Schema.makeFilter(hasNoControl, {
    expected: "an absolute path without control characters",
  }),
);

const argument = Schema.String.check(
  Schema.isBetweenLength(1, MAX_MCP_SERVER_ARG_LENGTH),
  Schema.makeFilter(hasNoControl, {
    expected: "an argument without control characters",
  }),
);

const isLoopbackHost = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname === "[::1]" ||
  /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/u.test(hostname);

/**
 * An HTTP server's address: https, or http to a loopback host; no
 * credentials, query or fragment, since a record holds no secret.
 */
export const isMcpServerUrl = (value: string): boolean => {
  if (!/^[!-~]+$/u.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === "https:" ||
      (url.protocol === "http:" && isLoopbackHost(url.hostname))) &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    !value.includes("?") &&
    !value.includes("#")
  );
};

const serverUrl = Schema.String.check(
  Schema.isBetweenLength(8, MAX_MCP_SERVER_URL_LENGTH),
  Schema.makeFilter(isMcpServerUrl, {
    expected:
      "an https URL, or http to a loopback host, without credentials, query or fragment",
  }),
);

/** How a harness reaches the server: a command it starts, or an HTTP address. */
export const mcpServerTransportEffectSchema = Schema.Union([
  Schema.Struct({
    args: Schema.Array(argument).check(Schema.isMaxLength(MAX_MCP_SERVER_ARGS)),
    command: commandPath,
    kind: Schema.Literal("stdio"),
  }),
  Schema.Struct({ kind: Schema.Literal("http"), url: serverUrl }),
]);

export const mcpServerSpecEffectSchema = Schema.Struct({
  name: mcpServerNameEffectSchema,
  transport: mcpServerTransportEffectSchema,
});

/**
 * The servers an Agent or a Session selects, by name: distinct, at most
 * `MAX_SESSION_MCP_SERVERS`.
 */
export const mcpServerNamesEffectSchema = Schema.Array(
  mcpServerNameEffectSchema,
).check(
  Schema.isMaxLength(MAX_SESSION_MCP_SERVERS),
  Schema.makeFilter((names) => new Set(names).size === names.length, {
    expected: "distinct server names",
  }),
);

export const mcpServerRecordEffectSchema = Schema.Struct({
  actorId: id,
  createdAt: recordedAtEffectSchema,
  name: mcpServerNameEffectSchema,
  revision,
  schemaVersion: Schema.Literal(MCP_SERVER_SCHEMA_VERSION),
  state: Schema.Literals(["active", "removed"]),
  transport: mcpServerTransportEffectSchema,
  updatedAt: recordedAtEffectSchema,
});

/** Takes no parameter; any key fails the schema. */
export const mcpServersListParametersEffectSchema = Schema.Record(
  Schema.String,
  Schema.Never,
);
/** Every active server, by name. */
export const mcpServersListResultEffectSchema = Schema.Struct({
  items: Schema.Array(mcpServerRecordEffectSchema).check(
    Schema.isMaxLength(MAX_MCP_SERVERS),
  ),
  method: Schema.Literal("mcp.servers.list"),
});

/** A change adds a server under a new name, or removes one at its revision. */
export const mcpServerChangeEffectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("add"),
    server: mcpServerSpecEffectSchema,
  }),
  Schema.Struct({
    expectedRevision: revision,
    kind: Schema.Literal("remove"),
    name: mcpServerNameEffectSchema,
  }),
]);

const change = { change: mcpServerChangeEffectSchema, commandId: id };
const confirmation = { inputDigest: digest, proof };

export const mcpServersChangePreviewParametersEffectSchema =
  Schema.Struct(change);
export const mcpServersChangeConfirmParametersEffectSchema = Schema.Struct({
  ...change,
  ...confirmation,
});

/** The preview names the server a removal ends at its current revision. */
export const mcpServersChangePreviewResultEffectSchema = Schema.Struct({
  ...change,
  ...confirmation,
  actorId: id,
  current: Schema.optional(mcpServerRecordEffectSchema),
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
  method: Schema.Literal("mcp.servers.change.preview"),
}).check(
  Schema.makeFilter(
    (value) =>
      Date.parse(value.issuedAt) < Date.parse(value.expiresAt) &&
      (value.change.kind === "add"
        ? value.current === undefined
        : value.current?.name === value.change.name &&
          value.current.state === "active" &&
          value.current.revision === value.change.expectedRevision),
    { expected: "a forward-timed preview of the server a change names" },
  ),
);

export const mcpServersChangeConfirmResultEffectSchema = Schema.Struct({
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: digest,
  kind: Schema.Literals(["add", "remove"]),
  method: Schema.Literal("mcp.servers.change.confirm"),
  receipt: commandReceiptEffectSchema,
  server: mcpServerRecordEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.actorId === value.actorId &&
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === MCP_SERVER_AGGREGATE_TYPE &&
      value.receipt.target.id === value.server.name &&
      value.receipt.aggregateRevision === value.server.revision &&
      value.receipt.createdAt === value.server.updatedAt &&
      value.server.state === (value.kind === "add" ? "active" : "removed"),
    { expected: "a confirmed change bound to its server and receipt" },
  ),
);

export const mcpServersRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("mcp.servers.list"),
    parameters: mcpServersListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("mcp.servers.change.preview"),
    parameters: mcpServersChangePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("mcp.servers.change.confirm"),
    parameters: mcpServersChangeConfirmParametersEffectSchema,
  }),
]);
export const mcpServersResultEffectSchema = Schema.Union([
  mcpServersListResultEffectSchema,
  mcpServersChangePreviewResultEffectSchema,
  mcpServersChangeConfirmResultEffectSchema,
]);
