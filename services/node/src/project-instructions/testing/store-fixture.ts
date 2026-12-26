import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, Option, Semaphore } from "effect";

import { makePreviewProofs } from "../../session/preview-proof/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import type {
  ProjectInstructionsRequest,
  ProjectInstructionsResult,
} from "../contract.js";
import {
  makeProjectInstructionsDatabaseOperations,
  type ProjectInstructionsDatabaseOperations,
} from "../database-operations.js";

export const OPERATOR = "actor_local_user";

/** The null a result or event carries for a missing value; the lint rule bans the literal. */
export const absent = Option.getOrNull(Option.none());

/** A key every test Node shares; a test that wants a forged preview gives its Node another key. */
export const TEST_PROOF_KEY = new Uint8Array(32).fill(7);

/**
 * A Session row in the workspace of `project_01`, the way a launch leaves it.
 * Its runtime is irrelevant to a Project's instructions, so it carries the Pi
 * identity that the Session table asks for instead of an executor binding.
 */
export const insertSession = (
  database: DatabaseSync,
  sessionId: string,
  workspaceId = "workspace_01",
): void => {
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, ?, 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(sessionId, workspaceId, sessionTestRecordedAt, sessionTestRecordedAt);
};

export type ProjectInstructionsTestStore = {
  readonly database: DatabaseSync;
  readonly operations: ProjectInstructionsDatabaseOperations;
  readonly run: (
    request: ProjectInstructionsRequest,
  ) => ReturnType<
    ProjectInstructionsDatabaseOperations["executeProjectInstructionsRequest"]
  >;
};

/** The Node's migrated database with its instructions operations, the Project `project_01` and the Session `session_01`. */
export const makeProjectInstructionsTestStore = Effect.gen(function* () {
  const database = makeSessionTestDatabase();
  insertSession(database, "session_01");
  const operations = makeProjectInstructionsDatabaseOperations({
    database,
    previewProofs: makePreviewProofs(TEST_PROOF_KEY),
    semaphore: yield* Semaphore.make(1),
  });
  return {
    database,
    operations,
    run: (request) =>
      operations.executeProjectInstructionsRequest(OPERATOR, request),
  } satisfies ProjectInstructionsTestStore;
});

export type InstructionsChange = {
  readonly commandId?: string;
  readonly expectedRevision?: string;
  readonly projectId?: string;
  readonly text?: string;
};

const changeOf = (input: InstructionsChange) =>
  ({
    commandId: input.commandId ?? "command_change",
    expectedRevision: input.expectedRevision ?? "0",
    projectId: input.projectId ?? "project_01",
    text: input.text ?? "Run the tests before you finish.",
  }) as const;

export const showInstructions = (projectId = "project_01") =>
  ({
    method: "project.instructions.show",
    parameters: { projectId },
  }) as const;

export const previewChange = (input: InstructionsChange) =>
  ({
    method: "project.instructions.change.preview",
    parameters: changeOf(input),
  }) as const;

/** The confirmation a person sends for the preview `previewed`, with any field overridden. */
export const confirmChange = (
  previewed: ProjectInstructionsResult,
  override: Partial<
    Extract<
      ProjectInstructionsRequest,
      { readonly method: "project.instructions.change.confirm" }
    >["parameters"]
  > = {},
) => {
  if (previewed.method !== "project.instructions.change.preview")
    throw new Error("The result is not a preview.");
  return {
    method: "project.instructions.change.confirm",
    parameters: {
      commandId: previewed.commandId,
      expectedRevision: previewed.expectedRevision,
      inputDigest: previewed.inputDigest,
      projectId: previewed.projectId,
      proof: previewed.proof,
      text: previewed.text,
      validUntil: previewed.validUntil,
      ...override,
    },
  } as const;
};

/** One whole change the way a person makes it: preview, then confirm what the preview returned. */
export const writeInstructions = (
  run: ProjectInstructionsTestStore["run"],
  input: InstructionsChange,
) =>
  run(previewChange(input)).pipe(
    Effect.flatMap((previewed) => run(confirmChange(previewed))),
  );

export const START = Date.parse("2026-11-23T10:00:00.000Z");
export const FIRST = "Run the tests before you finish.";
export const SECOND = "Run the tests and the linter before you finish.";

export const digestOf = (text: string): string =>
  `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;

export const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);

export const rows = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT project_id AS projectId, revision, text, digest,
         updated_at AS updatedAt, command_id AS commandId
       FROM project_instructions`,
    )
    .all();

export const events = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT aggregate_type AS aggregateType, aggregate_id AS aggregateId,
         aggregate_sequence AS sequence, command_id AS commandId,
         source, payload_json AS payload
       FROM domain_events WHERE event_type = 'project.instructions.changed'
       ORDER BY event_id`,
    )
    .all()
    .map((row) => ({
      aggregateId: row.aggregateId,
      aggregateType: row.aggregateType,
      commandId: row.commandId,
      payload: JSON.parse(String(row.payload)) as unknown,
      sequence: row.sequence,
      source: row.source,
    }));

/** What a refused change must leave alone: the document, every receipt and every event. */
export const stateOf = (database: DatabaseSync): string =>
  [
    "project_instructions",
    "command_receipts",
    "domain_events",
    "aggregate_revisions",
  ]
    .flatMap((table) => database.prepare(`SELECT * FROM ${table}`).all())
    .map((row) => JSON.stringify(row))
    .join("\n");
