import {
  MCP_SERVER_AGGREGATE_TYPE,
  type McpServerRecord,
} from "@maiaos/protocol";

import {
  canonicalJson,
  decodeJsonObject,
  hash,
} from "../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  type McpServersRequest,
  type McpServersResult,
  parseMcpServersRequest,
  parseMcpServersResult,
} from "./contract.js";
import {
  type ChangeConfirmRequest,
  digestOf,
  inWriteTransaction,
  mcpServersConflict,
  type McpServersStoreContext,
  type McpServersWriteContext,
  previewChange,
  requireApplicable,
  staleProof,
  takePreview,
} from "./preview.js";
import { listActiveServers, readServer } from "./record.js";

/** Exact replay survives proof consumption and expiry, so it binds the request alone. */
const confirmIdentity = (actorId: string, request: ChangeConfirmRequest) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(canonicalJson({ actorId, ...request.parameters })),
});

const requireProof = (
  write: McpServersWriteContext,
  request: ChangeConfirmRequest,
): void => {
  const { change, commandId, inputDigest, proof } = request.parameters;
  const preview = takePreview(write.database, proof);
  if (
    preview.actorId !== write.actorId ||
    preview.commandId !== commandId ||
    preview.inputDigest !== inputDigest ||
    canonicalJson(preview.change) !== canonicalJson(change) ||
    write.now < preview.issuedAt ||
    write.now >= preview.expiresAt ||
    inputDigest !== digestOf(write.actorId, { change, commandId })
  )
    throw staleProof();
};

type Change = ChangeConfirmRequest["parameters"]["change"];

const nameOf = (change: Change): string =>
  change.kind === "add" ? change.server.name : change.name;

const upsertActive = (
  write: McpServersWriteContext,
  input: {
    readonly revision: bigint;
    readonly server: Extract<Change, { kind: "add" }>["server"];
  },
): void => {
  write.database
    .prepare(
      `INSERT INTO mcp_servers(name, actor_id, transport_json, state, revision, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET actor_id = excluded.actor_id,
         transport_json = excluded.transport_json, state = 'active',
         revision = excluded.revision, updated_at = excluded.updated_at`,
    )
    .run(
      input.server.name,
      write.actorId,
      canonicalJson(input.server.transport),
      input.revision,
      write.now,
      write.now,
    );
};

/**
 * Applies a checked change. A removed server keeps its row as evidence; adding
 * its name again revives that row at the next revision.
 */
const apply = (write: McpServersWriteContext, change: Change): string => {
  requireApplicable(write.database, change);
  const name = nameOf(change);
  const prior = readServer(write.database, name);
  if (prior !== undefined && write.now < prior.updatedAt)
    throw mcpServersConflict(
      "The MCP server changed before the change was persisted.",
    );
  const revision = advanceSignedSqliteInteger(BigInt(prior?.revision ?? "0"));
  if (change.kind === "remove")
    write.database
      .prepare(
        "UPDATE mcp_servers SET state = 'removed', revision = ?, updated_at = ? WHERE name = ?",
      )
      .run(revision, write.now, name);
  else upsertActive(write, { revision, server: change.server });
  return name;
};

const EVENT_TYPE = {
  add: "mcp-server.added",
  remove: "mcp-server.removed",
} as const;

/** The receipt, event and replayable result of one applied change. */
const changeCommand = (
  write: McpServersWriteContext,
  request: ChangeConfirmRequest,
  server: McpServerRecord,
) => {
  const { change, commandId, inputDigest } = request.parameters;
  return {
    ...confirmIdentity(write.actorId, request),
    aggregateId: server.name,
    aggregateType: MCP_SERVER_AGGREGATE_TYPE,
    eventPayloadJson: JSON.stringify({
      name: server.name,
      revision: server.revision,
      state: server.state,
    }),
    eventType: EVENT_TYPE[change.kind],
    resultJson: JSON.stringify({
      actorId: write.actorId,
      commandId,
      inputDigest,
      kind: change.kind,
      method: request.method,
      server,
    }),
    targetId: server.name,
    targetType: MCP_SERVER_AGGREGATE_TYPE,
  };
};

/** One transaction checks the proof, applies the change and records the receipt and event. */
const commitChange = (
  context: McpServersStoreContext,
  request: ChangeConfirmRequest,
): PersistedCommandResult =>
  inWriteTransaction(context, (write) => {
    requireProof(write, request);
    const server = readServer(
      write.database,
      apply(write, request.parameters.change),
    );
    if (server === undefined) throw staleProof();
    return commitCommandInCurrentTransaction(
      write.database,
      changeCommand(write, request, server),
      write.now,
    );
  });

const confirm = (
  context: McpServersStoreContext,
  request: ChangeConfirmRequest,
): McpServersResult => {
  const persisted =
    findPersistedCommand(
      context.database,
      confirmIdentity(context.actorId, request),
    ) ?? commitChange(context, request);
  return parseMcpServersResult({
    ...decodeJsonObject(persisted.resultJson),
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(
      request.parameters.commandId,
      persisted,
    ),
  });
};

/** Lists, previews or confirms on the Node's single writer. */
export const executeMcpServersStoreRequest = (
  context: McpServersStoreContext,
  raw: McpServersRequest,
): McpServersResult => {
  const request = parseMcpServersRequest(raw);
  switch (request.method) {
    case "mcp.servers.list":
      return parseMcpServersResult({
        items: listActiveServers(context.database),
        method: "mcp.servers.list",
      });
    case "mcp.servers.change.preview":
      return previewChange(context, request);
    case "mcp.servers.change.confirm":
      return confirm(context, request);
  }
};
