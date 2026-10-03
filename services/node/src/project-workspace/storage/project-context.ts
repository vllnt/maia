import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  MAX_PROJECT_CONTEXT_NOTES_PER_PROJECT,
  PROJECT_CONTEXT_NOTE_SCHEMA_VERSION,
  type ProjectContextListParameters,
  projectContextListParametersSchema,
  type ProjectContextListResult,
  projectContextListResultSchema,
  type ProjectContextNote,
  projectContextNoteSchema,
  type ProjectContextRecordParameters,
  projectContextRecordParametersSchema,
  type ProjectContextRecordResult,
  projectContextRecordResultSchema,
  type ProjectContextShowParameters,
  projectContextShowParametersSchema,
  type ProjectContextShowResult,
  projectContextShowResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const newId = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

const recordPayloadSchema = Schema.Struct({ note: Schema.Unknown });
const decodeRecordPayload = Schema.decodeUnknownSync(recordPayloadSchema);

const noteRowSchema = Schema.Struct({
  attribution: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  id: Schema.String,
  projectId: Schema.String,
  sequence: Schema.BigInt,
});
const decodeNoteRow = Schema.decodeUnknownSync(noteRowSchema);
const countRowSchema = Schema.Struct({ value: Schema.BigInt });
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);
const revisionRowSchema = Schema.Struct({ revision: Schema.BigInt });
const decodeRevisionRow = Schema.decodeUnknownSync(revisionRowSchema);

const noteSelect = `SELECT note_id AS id, project_id AS projectId, sequence,
  attribution, body, created_at AS createdAt FROM project_context_notes`;

const toNote = (row: unknown): ProjectContextNote => {
  const decoded = decodeNoteRow(row);
  return projectContextNoteSchema.parse({
    attribution: decoded.attribution,
    body: decoded.body,
    createdAt: decoded.createdAt,
    id: decoded.id,
    projectId: decoded.projectId,
    schemaVersion: PROJECT_CONTEXT_NOTE_SCHEMA_VERSION,
    sequence: decoded.sequence.toString(),
  });
};

const decodePersistedMutationResult = <TResult>(
  message: string,
  decode: () => TResult,
): TResult => {
  try {
    return decode();
  } catch (error) {
    if (error instanceof NodeRuntimeError) {
      throw error;
    }
    throw makeNodeRuntimeError("storage_corrupt", message);
  }
};

export const projectContextRecordResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): ProjectContextRecordResult =>
  decodePersistedMutationResult(
    "The persisted project context record is invalid.",
    () => {
      const payload = decodeRecordPayload(JSON.parse(result.resultJson));
      return projectContextRecordResultSchema.parse({
        delivery: result.duplicate ? "duplicate" : "new",
        method: "project.context.record",
        note: projectContextNoteSchema.parse(payload.note),
        receipt: commandReceiptFromPersisted(commandId, result),
      });
    },
  );

const requireProject = (database: DatabaseSync, projectId: string): void => {
  const row = database
    .prepare("SELECT project_id FROM projects WHERE project_id = ?")
    .get(projectId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The project was not found.",
    );
  }
};

const readContextRevision = (
  database: DatabaseSync,
  projectId: string,
): bigint => {
  const row = statementWithBigInts(
    database,
    `SELECT revision FROM aggregate_revisions
     WHERE aggregate_type = 'project-context' AND aggregate_id = ?`,
  ).get(projectId);
  return row === undefined ? 0n : decodeRevisionRow(row).revision;
};

const readNoteCount = (database: DatabaseSync, projectId: string): bigint => {
  const row = statementWithBigInts(
    database,
    "SELECT count(*) AS value FROM project_context_notes WHERE project_id = ?",
  ).get(projectId);
  return row === undefined ? 0n : decodeCountRow(row).value;
};

const readNextSequence = (
  database: DatabaseSync,
  projectId: string,
): bigint => {
  const row = statementWithBigInts(
    database,
    `SELECT coalesce(max(sequence), 0) AS value
     FROM project_context_notes WHERE project_id = ?`,
  ).get(projectId);
  const current = row === undefined ? 0n : decodeCountRow(row).value;
  return current + 1n;
};

const insertNote = (
  database: DatabaseSync,
  commandId: string,
  note: ProjectContextNote,
): void => {
  database
    .prepare(
      `INSERT INTO project_context_notes(
        note_id, project_id, sequence, attribution, body, command_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      note.id,
      note.projectId,
      BigInt(note.sequence),
      note.attribution,
      note.body,
      commandId,
      note.createdAt,
    );
};

type RecordProjectContextInput = {
  readonly actorId: string;
  readonly parameters: ProjectContextRecordParameters;
  readonly requestDigest: string;
};

const requireNoteCapacity = (
  database: DatabaseSync,
  projectId: string,
): void => {
  if (
    readNoteCount(database, projectId) >=
    BigInt(MAX_PROJECT_CONTEXT_NOTES_PER_PROJECT)
  ) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The project context note limit was reached.",
    );
  }
};

const projectContextRecordCommand = (input: {
  readonly actorId: string;
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly note: ProjectContextNote;
  readonly requestDigest: string;
}) => ({
  actorId: input.actorId,
  aggregateId: input.note.projectId,
  aggregateType: "project-context" as const,
  commandId: input.commandId,
  eventPayloadJson: JSON.stringify({
    noteId: input.note.id,
    projectId: input.note.projectId,
  }),
  eventType: "project.context.recorded",
  expectedRevision: readContextRevision(input.database, input.note.projectId),
  method: "project.context.record" as const,
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({ note: input.note }),
  targetId: input.note.projectId,
  targetType: "project" as const,
});

const commitProjectContextNote = (input: {
  readonly actorId: string;
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly note: ProjectContextNote;
  readonly recordedAt: string;
  readonly requestDigest: string;
}): PersistedCommandResult =>
  commitCommandWithMutation({
    database: input.database,
    input: projectContextRecordCommand(input),
    mutate: () => {
      requireNoteCapacity(input.database, input.note.projectId);
      insertNote(input.database, input.commandId, input.note);
    },
    recordedAt: input.recordedAt,
  });

export const recordProjectContext = (
  database: DatabaseSync,
  rawInput: RecordProjectContextInput,
  recordedAt: string,
): ProjectContextRecordResult => {
  const parameters = projectContextRecordParametersSchema.parse(
    rawInput.parameters,
  );
  requireProject(database, parameters.projectId);
  const note = projectContextNoteSchema.parse({
    attribution: parameters.attribution,
    body: parameters.body,
    createdAt: recordedAt,
    id: newId("note"),
    projectId: parameters.projectId,
    schemaVersion: PROJECT_CONTEXT_NOTE_SCHEMA_VERSION,
    sequence: readNextSequence(database, parameters.projectId).toString(),
  });
  return projectContextRecordResultFromCommand(
    parameters.commandId,
    commitProjectContextNote({
      actorId: rawInput.actorId,
      commandId: parameters.commandId,
      database,
      note,
      recordedAt,
      requestDigest: rawInput.requestDigest,
    }),
  );
};

export const listProjectContext = (
  database: DatabaseSync,
  rawParameters: ProjectContextListParameters,
): ProjectContextListResult => {
  const parameters = projectContextListParametersSchema.parse(rawParameters);
  requireProject(database, parameters.projectId);
  const notes = statementWithBigInts(
    database,
    `${noteSelect} WHERE project_id = ? AND sequence > ?
     ORDER BY sequence LIMIT ?`,
  )
    .all(
      parameters.projectId,
      BigInt(parameters.afterCursor ?? "0"),
      parameters.limit + 1,
    )
    .map((row) => toNote(row));
  const visible = notes.slice(0, parameters.limit);
  const last = visible.at(-1);
  return projectContextListResultSchema.parse({
    items: visible,
    method: "project.context.list",
    ...(notes.length > parameters.limit && last !== undefined
      ? { nextCursor: last.sequence }
      : {}),
  });
};

export const showProjectContext = (
  database: DatabaseSync,
  rawParameters: ProjectContextShowParameters,
): ProjectContextShowResult => {
  const parameters = projectContextShowParametersSchema.parse(rawParameters);
  const row = statementWithBigInts(
    database,
    `${noteSelect} WHERE note_id = ?`,
  ).get(parameters.noteId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The project context note was not found.",
    );
  }
  return projectContextShowResultSchema.parse({
    method: "project.context.show",
    note: toNote(row),
  });
};
