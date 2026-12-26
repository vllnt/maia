import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  makePreviewProofs,
  type PreviewProofs,
} from "../../session/preview-proof/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import {
  makeProjectKnowledgeDatabaseOperations,
  type ProjectKnowledgeDatabaseOperations,
} from "../database-operations.js";
import type {
  ProjectKnowledgeOperatorRequest,
  ProjectKnowledgeOperatorResult,
} from "../stored/index.js";

export const OPERATOR = "actor_local_user";
export const OTHER_ACTOR = "actor_other_user";
export const PROJECT = "project_alpha";
export const OTHER_PROJECT = "project_beta";
export const SESSION = "session_alpha";
export const OTHER_SESSION = "session_beta";

export const sha256Text = (text: string | Uint8Array): string =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

export type KnowledgeTestStore = {
  readonly database: DatabaseSync;
  readonly operations: ProjectKnowledgeDatabaseOperations;
  readonly previewProofs: PreviewProofs;
  readonly run: (
    request: ProjectKnowledgeOperatorRequest,
  ) => Effect.Effect<ProjectKnowledgeOperatorResult, unknown>;
  readonly runAs: (
    actorId: string,
    request: ProjectKnowledgeOperatorRequest,
  ) => Effect.Effect<ProjectKnowledgeOperatorResult, unknown>;
};

/** The knowledge operations over `database`, with the one preview-proof key every test shares. */
export const knowledgeStoreOver = (database: DatabaseSync) =>
  Effect.gen(function* () {
    const previewProofs = makePreviewProofs(new Uint8Array(32).fill(7));
    const operations = makeProjectKnowledgeDatabaseOperations({
      database,
      semaphore: yield* Semaphore.make(1),
    });
    const runAs: KnowledgeTestStore["runAs"] = (actorId, request) =>
      operations.executeProjectKnowledgeRequest({
        actorId,
        previewProofs,
        request,
      });
    return {
      database,
      operations,
      previewProofs,
      run: (request) => runAs(OPERATOR, request),
      runAs,
    } satisfies KnowledgeTestStore;
  });

/** A Session row the way a launch leaves it; its runtime is irrelevant to a Project's knowledge. */
const seedSession = (
  database: DatabaseSync,
  projectId: string,
  sessionId: string,
): void => {
  const workspaceId = `workspace_${projectId}`;
  seedSessionTestWorkspace(database, {
    projectId,
    revision: 2n,
    workspaceId,
  });
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, ?, 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(sessionId, workspaceId, sessionTestRecordedAt, sessionTestRecordedAt);
};

/**
 * The Node's migrated database with its knowledge operations, two Projects
 * each with a Session, on a clock fixed at the seed time.
 */
export const makeKnowledgeTestStore = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(sessionTestRecordedAt));
  const database = makeSessionTestDatabase();
  seedSession(database, PROJECT, SESSION);
  seedSession(database, OTHER_PROJECT, OTHER_SESSION);
  return yield* knowledgeStoreOver(database);
});

/** The code and message of the failure an effect ends with. */
export const failureOf = (effect: Effect.Effect<unknown, unknown>) =>
  Effect.flip(effect).pipe(
    Effect.map((error) => ({
      code: error instanceof NodeRuntimeError ? error.code : "not_runtime",
      message: error instanceof Error ? error.message : String(error),
    })),
  );

export type TextFiles = readonly (readonly [path: string, text: string])[];

export type ManifestEntry = {
  readonly bytes: number;
  readonly path: string;
  readonly sha256: string;
};

export const manifestOf = (files: TextFiles): readonly ManifestEntry[] =>
  files.map(([path, text]) => ({
    bytes: Buffer.byteLength(text, "utf8"),
    path,
    sha256: sha256Text(text),
  }));

export type AddInput = {
  readonly commandId?: string;
  readonly expectedRevision?: string;
  readonly files?: TextFiles;
  readonly manifest?: readonly ManifestEntry[];
  readonly projectId?: string;
};

export const addParameters = (input: AddInput) => ({
  commandId: input.commandId ?? "command_add",
  expectedRevision: input.expectedRevision ?? "0",
  files: input.manifest ?? manifestOf(input.files ?? []),
  projectId: input.projectId ?? PROJECT,
});

export const previewAdd = (input: AddInput) =>
  ({
    method: "project.knowledge.add.preview",
    parameters: addParameters(input),
  }) as const;

export const chunkRequest = (input: {
  readonly bytes: Uint8Array;
  readonly commandId?: string;
  readonly data?: string;
  readonly offset: number;
  readonly path: string;
  readonly projectId?: string;
  readonly sha256?: string;
}) =>
  ({
    method: "project.knowledge.add.chunk",
    parameters: {
      commandId: input.commandId ?? "command_add",
      data: input.data ?? Buffer.from(input.bytes).toString("base64"),
      offset: input.offset,
      path: input.path,
      projectId: input.projectId ?? PROJECT,
      sha256: input.sha256 ?? sha256Text(input.bytes),
    },
  }) as const;

export const commitRequest = (commandId = "command_add", projectId = PROJECT) =>
  ({
    method: "project.knowledge.add.commit",
    parameters: { commandId, projectId },
  }) as const;

export const listRequest = (projectId = PROJECT) =>
  ({ method: "project.knowledge.list", parameters: { projectId } }) as const;

export const previewRemove = (input: {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly paths: readonly string[];
  readonly projectId?: string;
}) =>
  ({
    method: "project.knowledge.remove.preview",
    parameters: {
      commandId: input.commandId ?? "command_remove",
      expectedRevision: input.expectedRevision,
      paths: input.paths,
      projectId: input.projectId ?? PROJECT,
    },
  }) as const;

/** The confirmation a preview earned, as a confirm request carries it. */
export const confirmationOf = (result: ProjectKnowledgeOperatorResult) => {
  if (
    result.method !== "project.knowledge.add.preview" &&
    result.method !== "project.knowledge.remove.preview"
  )
    throw new Error(`Expected a preview, got ${result.method}.`);
  const { inputDigest, proof, validUntil } = result;
  return { inputDigest, proof, validUntil };
};

export const confirmAddRequest = (
  input: AddInput,
  preview: ProjectKnowledgeOperatorResult,
) =>
  ({
    method: "project.knowledge.add.confirm",
    parameters: { ...addParameters(input), ...confirmationOf(preview) },
  }) as const;

/** The receipt a landed change carries, or nothing for a result that has none. */
export const receiptOf = (result: ProjectKnowledgeOperatorResult): unknown =>
  "receipt" in result ? result.receipt : undefined;

const chunksOf = (bytes: Uint8Array, size: number): readonly Uint8Array[] =>
  Array.from({ length: Math.ceil(bytes.byteLength / size) }, (_, index) =>
    bytes.subarray(index * size, (index + 1) * size),
  );

/** Sends one file's bytes in order, `size` bytes a chunk. */
export const sendFile = (
  store: KnowledgeTestStore,
  input: {
    readonly bytes: Uint8Array;
    readonly commandId?: string;
    readonly path: string;
    readonly projectId?: string;
    readonly size?: number;
  },
) =>
  Effect.forEach(
    chunksOf(input.bytes, input.size ?? 4),
    (bytes, index) =>
      store.run(
        chunkRequest({
          bytes,
          ...(input.commandId === undefined
            ? {}
            : { commandId: input.commandId }),
          offset: index * (input.size ?? 4),
          path: input.path,
          ...(input.projectId === undefined
            ? {}
            : { projectId: input.projectId }),
        }),
      ),
    { discard: true },
  );

/** Previews and confirms an add, leaving its upload open and empty. */
export const openAdd = (store: KnowledgeTestStore, input: AddInput) =>
  Effect.gen(function* () {
    const preview = yield* store.run(previewAdd(input));
    const confirmed = yield* store.run(confirmAddRequest(input, preview));
    return { confirmed, preview };
  });

/** A whole add: preview, confirm, every chunk, commit. */
export const addFiles = (store: KnowledgeTestStore, input: AddInput) =>
  Effect.gen(function* () {
    yield* openAdd(store, input);
    yield* Effect.forEach(
      input.files ?? [],
      ([path, text]) =>
        sendFile(store, {
          bytes: Buffer.from(text, "utf8"),
          ...(input.commandId === undefined
            ? {}
            : { commandId: input.commandId }),
          path,
          ...(input.projectId === undefined
            ? {}
            : { projectId: input.projectId }),
        }),
      { discard: true },
    );
    return yield* store.run(commitRequest(input.commandId, input.projectId));
  });

export const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);

/**
 * Stores files without a command, receipt or revision change: a set a Project
 * already holds when a test starts.
 */
export const seedFiles = (
  database: DatabaseSync,
  files: readonly { readonly bytes: number; readonly path: string }[],
  projectId = PROJECT,
): void => {
  const insert = database.prepare(
    `INSERT INTO project_knowledge_files(project_id, path, bytes, sha256, content, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  files.forEach(({ bytes, path }) => {
    const content = "x".repeat(bytes);
    insert.run(
      projectId,
      path,
      bytes,
      sha256Text(content),
      content,
      sessionTestRecordedAt,
    );
  });
};

export const knowledgeEvents = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT aggregate_type AS aggregateType, aggregate_id AS aggregateId,
         aggregate_sequence AS sequence, command_id AS commandId,
         payload_json AS payload
       FROM domain_events WHERE event_type = 'project.knowledge.changed'
       ORDER BY event_id`,
    )
    .all()
    .map((row) => {
      const payload: unknown = JSON.parse(String(row.payload));
      return {
        aggregateId: row.aggregateId,
        aggregateType: row.aggregateType,
        commandId: row.commandId,
        payload,
        sequence: row.sequence,
      };
    });

export const storedText = (
  database: DatabaseSync,
  path: string,
  projectId = PROJECT,
): string | undefined => {
  const row = database
    .prepare(
      "SELECT content FROM project_knowledge_files WHERE project_id = ? AND path = ?",
    )
    .get(projectId, path);
  return row === undefined ? undefined : String(row.content);
};
