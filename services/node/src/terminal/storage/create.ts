import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type Terminal,
  TERMINAL_SCHEMA_VERSION,
  type TerminalCreateParameters,
  terminalCreateParametersSchema,
  type TerminalCreateResult,
  terminalCreateResultSchema,
  terminalSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

import {
  statementWithBigInts,
  TERMINAL_AGGREGATE_TYPE,
} from "./record/index.js";

type UnavailableTerminal = Extract<Terminal, { readonly state: "unavailable" }>;
type UnavailableTerminalCreateResult = Extract<
  TerminalCreateResult,
  { readonly accepted: false }
>;
type UnavailableTerminalCreateParameters = Exclude<
  TerminalCreateParameters,
  { readonly mode: "interactive" }
>;

export type TerminalPlatform =
  UnavailableTerminal["unavailability"]["platform"];

type CreateTerminalInput = {
  readonly actorId: string;
  readonly parameters: UnavailableTerminalCreateParameters;
  readonly platform: TerminalPlatform;
  readonly requestDigest: string;
};

const workspaceSnapshotRowSchema = Schema.Struct({
  projectId: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
});
const decodeWorkspaceSnapshotRow = Schema.decodeUnknownSync(
  workspaceSnapshotRowSchema,
);

const readWorkspaceSnapshot = (
  database: DatabaseSync,
  workspaceId: string,
): typeof workspaceSnapshotRowSchema.Type => {
  const row = statementWithBigInts(
    database,
    `SELECT project_id AS projectId, revision, state
     FROM workspaces WHERE workspace_id = ?`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  }
  const workspace = decodeWorkspaceSnapshotRow(row);
  if (workspace.state !== "ready") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace is not ready for a terminal request.",
      true,
    );
  }
  return workspace;
};

const unavailabilityCodeForPlatform = (
  platform: TerminalPlatform,
): UnavailableTerminal["unavailability"]["code"] =>
  platform === "win32" || platform === "other"
    ? "platform_unsupported"
    : "terminal_containment_unsupported";

const makeTerminal = (
  input: CreateTerminalInput,
  workspace: typeof workspaceSnapshotRowSchema.Type,
  recordedAt: string,
): UnavailableTerminal => {
  const terminal = terminalSchema.parse({
    chunkHead: "0",
    createdAt: recordedAt,
    id: `terminal_${randomUUID().replaceAll("-", "")}`,
    projectId: workspace.projectId,
    revision: "1",
    schemaVersion: TERMINAL_SCHEMA_VERSION,
    state: "unavailable",
    unavailability: {
      code: unavailabilityCodeForPlatform(input.platform),
      platform: input.platform,
    },
    updatedAt: recordedAt,
    workspaceId: input.parameters.workspaceId,
    workspaceRevision: workspace.revision.toString(),
  });
  if (terminal.state !== "unavailable") {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The unavailable Terminal constructor produced a live Terminal.",
    );
  }
  return terminal;
};

const makeTerminalCreateCommand = (input: {
  readonly command: CreateTerminalInput;
  readonly terminal: UnavailableTerminal;
}): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.terminal.id,
  aggregateType: TERMINAL_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    code: input.terminal.unavailability.code,
    platform: input.terminal.unavailability.platform,
    projectId: input.terminal.projectId,
    workspaceId: input.terminal.workspaceId,
    workspaceRevision: input.terminal.workspaceRevision,
  }),
  eventType: "terminal.create.rejected",
  expectedRevision: 0n,
  method: "terminal.create",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(input.terminal),
  targetId: input.terminal.id,
  targetType: TERMINAL_AGGREGATE_TYPE,
});

const requireUnchangedWorkspace = (
  database: DatabaseSync,
  terminal: UnavailableTerminal,
): void => {
  const workspace = readWorkspaceSnapshot(database, terminal.workspaceId);
  if (
    workspace.projectId !== terminal.projectId ||
    workspace.revision.toString() !== terminal.workspaceRevision
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace changed before the terminal request was recorded.",
      true,
    );
  }
};

const insertTerminal = (
  database: DatabaseSync,
  terminal: UnavailableTerminal,
): void => {
  database
    .prepare(
      `INSERT INTO terminals(
        terminal_id, workspace_id, workspace_revision, platform,
        unavailability_code, state, revision, chunk_head, created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      terminal.id,
      terminal.workspaceId,
      BigInt(terminal.workspaceRevision),
      terminal.unavailability.platform,
      terminal.unavailability.code,
      terminal.state,
      BigInt(terminal.revision),
      BigInt(terminal.chunkHead),
      terminal.createdAt,
      terminal.updatedAt,
    );
};

const decodePersistedTerminalCreate = (
  commandId: string,
  result: PersistedCommandResult,
): UnavailableTerminalCreateResult => {
  try {
    const decoded = terminalCreateResultSchema.parse({
      accepted: false,
      delivery: result.duplicate ? "duplicate" : "new",
      method: "terminal.create",
      receipt: commandReceiptFromPersisted(commandId, result),
      terminal: terminalSchema.parse(JSON.parse(result.resultJson)),
    });
    if (!("accepted" in decoded) || decoded.accepted) {
      throw makeNodeRuntimeError(
        "storage_corrupt",
        "The unavailable Terminal receipt decoded as a live mutation.",
      );
    }
    return decoded;
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted terminal request result is invalid.",
    );
  }
};

const persistNewTerminal = (input: {
  readonly command: CreateTerminalInput;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly terminal: UnavailableTerminal;
}): PersistedCommandResult =>
  commitCommandWithMutation({
    database: input.database,
    input: makeTerminalCreateCommand({
      command: input.command,
      terminal: input.terminal,
    }),
    mutate: () => {
      requireUnchangedWorkspace(input.database, input.terminal);
      insertTerminal(input.database, input.terminal);
    },
    recordedAt: input.recordedAt,
  });

const createNewTerminal = (
  database: DatabaseSync,
  input: {
    readonly command: CreateTerminalInput;
    readonly parameters: UnavailableTerminalCreateParameters;
    readonly recordedAt: string;
  },
): UnavailableTerminalCreateResult => {
  const workspace = readWorkspaceSnapshot(
    database,
    input.parameters.workspaceId,
  );
  const terminal = makeTerminal(
    { ...input.command, parameters: input.parameters },
    workspace,
    input.recordedAt,
  );
  const result = persistNewTerminal({
    command: input.command,
    database,
    recordedAt: input.recordedAt,
    terminal,
  });
  return decodePersistedTerminalCreate(input.parameters.commandId, result);
};

export const createTerminal = (
  database: DatabaseSync,
  input: CreateTerminalInput,
  recordedAt: string,
): UnavailableTerminalCreateResult => {
  const parameters = terminalCreateParametersSchema.parse(input.parameters);
  if ("mode" in parameters) {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The unavailable Terminal path does not admit an interactive Terminal request.",
    );
  }
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "terminal.create",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return decodePersistedTerminalCreate(parameters.commandId, existing);
  }
  return createNewTerminal(database, {
    command: input,
    parameters,
    recordedAt,
  });
};

export const terminalCreateResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): UnavailableTerminalCreateResult =>
  decodePersistedTerminalCreate(commandId, result);
