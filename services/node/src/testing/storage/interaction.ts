import { DatabaseSync } from "node:sqlite";

import {
  type InteractionCreateParameters,
  interactionCreateParametersSchema,
} from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";

import {
  type InteractionRequest,
  makeInteractionDatabaseOperations,
} from "../../interaction/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";

const epoch = "1970-01-01T00:00:00.000Z";
export const seedInteractionFixtureDatabase = (
  database: DatabaseSync,
): void => {
  configureDatabase(database);
  applyMigrations(database, 34, epoch);
  database.exec(`
    INSERT INTO projects(project_id,name,revision,created_at,updated_at) VALUES
      ('project_01','First',1,'${epoch}','${epoch}'),('project_02','Second',1,'${epoch}','${epoch}');
    INSERT INTO workspaces(workspace_id,project_id,name,kind,state,revision,created_at,updated_at) VALUES
      ('workspace_01','project_01','First','local-main','ready',1,'${epoch}','${epoch}'),
      ('workspace_02','project_02','Second','local-main','ready',1,'${epoch}','${epoch}');
    INSERT INTO sessions(session_id,workspace_id,workspace_revision,runtime,profile,state,revision,created_at,updated_at) VALUES
      ('session_01','workspace_01',1,'pi','pi-rpc','idle',1,'${epoch}','${epoch}'),
      ('session_02','workspace_01',1,'pi','pi-rpc','idle',1,'${epoch}','${epoch}'),
      ('session_03','workspace_02',1,'pi','pi-rpc','idle',1,'${epoch}','${epoch}');
  `);
  applyMigrations(database, LATEST_SCHEMA_VERSION, epoch);
};
export const interactionFixture = Effect.gen(function* () {
  const database = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (value) =>
      Effect.sync(() => {
        value.close();
      }),
  );
  yield* Effect.sync(() => {
    seedInteractionFixtureDatabase(database);
  });
  let id = 0;
  const operations = makeInteractionDatabaseOperations(
    database,
    yield* Semaphore.make(1),
    {
      cursorSecret: "a".repeat(64),
      makeId: () => `interaction_${String(++id)}`,
    },
  );
  const run = (request: InteractionRequest, actorId = "actor_local_user") =>
    operations.executeInteractionRequest(actorId, request);
  return { database, operations, run };
});
export const createRequest = (
  commandId: string,
  overrides: Partial<InteractionCreateParameters> = {},
): InteractionRequest & { readonly method: "interaction.create" } => ({
  method: "interaction.create",
  parameters: interactionCreateParametersSchema.parse({
    body: "Record <b>literal</b> preference\nNo command is authorized.",
    commandId,
    expectedSessionRevision: "1",
    kind: "question",
    origin: { kind: "external-cli" },
    projectId: "project_01",
    sessionId: "session_01",
    subject: "Progress",
    ...overrides,
  }),
});
export const showRequest = (
  interactionId = "interaction_1",
): InteractionRequest & { readonly method: "interaction.show" } => ({
  method: "interaction.show",
  parameters: { interactionId },
});
export const listRequest = (
  overrides: Partial<
    Extract<
      InteractionRequest,
      { readonly method: "interaction.list" }
    >["parameters"]
  > = {},
): InteractionRequest & { readonly method: "interaction.list" } => ({
  method: "interaction.list",
  parameters: {
    limit: 8,
    projectId: "project_01",
    sessionId: "session_01",
    ...overrides,
  },
});
export const answerRequest = (
  commandId = "command_answer",
): InteractionRequest & { readonly method: "interaction.respond" } => ({
  method: "interaction.respond",
  parameters: {
    answer: {
      kind: "text",
      value: "Synthetic private answer\nYes is not approval.",
    },
    commandId,
    expectedRevision: "1",
    interactionId: "interaction_1",
  },
});
export const cancelRequest = (
  commandId = "command_cancel",
): InteractionRequest & { readonly method: "interaction.cancel" } => ({
  method: "interaction.cancel",
  parameters: {
    commandId,
    expectedRevision: "1",
    interactionId: "interaction_1",
  },
});
export const databaseSnapshot = (database: DatabaseSync) =>
  Effect.sync(() => ({
    aggregates: database.prepare("SELECT * FROM aggregate_revisions").all(),
    changes: database.prepare("SELECT total_changes() AS changes").get(),
    events: database.prepare("SELECT * FROM domain_events").all(),
    interactions: database.prepare("SELECT * FROM interactions").all(),
    receipts: database.prepare("SELECT * FROM command_receipts").all(),
    resolutions: database
      .prepare("SELECT * FROM interaction_resolutions")
      .all(),
    sessions: database.prepare("SELECT * FROM sessions").all(),
  }));
