import type { DatabaseSync } from "node:sqlite";

import type {
  ProjectPageBlockDefinition,
  ProjectPagePatchOp,
} from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";

import { nodeAutomationActorId } from "../../node-automation/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestProject,
  sessionTestRecordedAt,
} from "../../testing/database.js";
import { sessionPageCaller } from "../caller.js";
import {
  makeProjectPageDatabaseOperations,
  type ProjectPageSessionPrincipal,
} from "../database-operations.js";
import { homePageId, insertHomePage } from "../home.js";
import type {
  ProjectPageCaller,
  ProjectPageRequest,
  ProjectPageResult,
} from "../stored/index.js";

export const OPERATOR: ProjectPageCaller = {
  actor: { principal: { id: "actor_local_user", kind: "person" } },
  actorId: "actor_local_user",
};

/** An orchestrator Session of `project_01` started from the Agent `builder`, spawned by `session_parent`. */
export const SESSION_OF_PROJECT_01 = sessionPageCaller({
  actorId: "actor_local_user",
  agentId: "builder",
  parentChain: ["session_parent"],
  projectId: "project_01",
  role: "orchestrator",
  sessionId: "session_child",
});

/** A worker Session of `project_01` started from the Agent `helper`. */
export const WORKER_OF_PROJECT_01 = sessionPageCaller({
  actorId: "actor_session_worker",
  agentId: "helper",
  parentChain: ["session_child"],
  projectId: "project_01",
  role: "worker",
  sessionId: "session_worker",
});

/** A Session of `project_02`, under the same person as the one above. */
export const SESSION_OF_PROJECT_02 = sessionPageCaller({
  actorId: "actor_local_user",
  agentId: "builder",
  parentChain: [],
  projectId: "project_02",
  role: "orchestrator",
  sessionId: "session_other",
});

export const HOME_01 = homePageId("project_01");
export const HOME_02 = homePageId("project_02");

export type PageTestStore = {
  readonly database: DatabaseSync;
  readonly run: (
    request: ProjectPageRequest,
    caller?: ProjectPageCaller,
  ) => Effect.Effect<ProjectPageResult, unknown>;
  /** One request as a Session's own credential: the Node reads its Agent, parents and routine. */
  readonly runAsSession: (
    session: ProjectPageSessionPrincipal,
    request: ProjectPageRequest,
  ) => Effect.Effect<ProjectPageResult, unknown>;
};

/**
 * The Node's migrated database with `project_01` and `project_02`, each with
 * the Home the migration gives an existing Project, and the Page operations
 * with deterministic Page ids.
 */
export const makePageTestStore = Effect.gen(function* () {
  const database = makeSessionTestDatabase();
  seedSessionTestProject(database, "project_02");
  insertHomePage(database, "project_01", sessionTestRecordedAt);
  insertHomePage(database, "project_02", sessionTestRecordedAt);
  const ids = { next: 0 };
  const operations = makeProjectPageDatabaseOperations({
    database,
    makeId: Effect.sync(() => {
      ids.next += 1;
      return `test_${String(ids.next)}`;
    }),
    semaphore: yield* Semaphore.make(1),
  });
  return {
    database,
    run: (request, caller = OPERATOR) =>
      operations.executeProjectPageRequest(caller, request),
    runAsSession: operations.executeSessionPageRequest,
  } satisfies PageTestStore;
});

/** A `block.set` of a markdown block to `text`, expecting `expectedRevision`. */
export const setText = (
  blockId: string,
  text: string,
  expectedRevision = "1",
): ProjectPagePatchOp => ({
  blockId,
  body: { text },
  expectedRevision,
  op: "block.set",
  type: "markdown",
});

/** A `block.set` of a markdown block at revision 1 that also names its editors. */
export const setEditors = (
  blockId: string,
  text: string,
  editors: readonly string[],
): ProjectPagePatchOp => ({
  blockId,
  body: { text },
  editors,
  expectedRevision: "1",
  op: "block.set",
  type: "markdown",
});

export const patch = (
  commandId: string,
  ops: readonly ProjectPagePatchOp[],
  extra: {
    readonly expectedStructureRevision?: string;
    readonly pageId?: string;
  } = {},
): ProjectPageRequest => ({
  method: "project.page.patch",
  parameters: {
    commandId,
    ops,
    pageId: extra.pageId ?? HOME_01,
    projectId: "project_01",
    ...(extra.expectedStructureRevision === undefined
      ? {}
      : { expectedStructureRevision: extra.expectedStructureRevision }),
  },
});

export const showHome: ProjectPageRequest = {
  method: "project.page.show",
  parameters: { projectId: "project_01", slug: "home" },
};

export const createRelease = (
  commandId = "command_create",
  slug = "release",
): ProjectPageRequest => ({
  method: "project.page.create",
  parameters: {
    blocks: [
      {
        body: {
          measuredAt: "2026-12-03T09:00:00.000Z",
          unit: "min",
          value: 12,
        },
        id: "blk_ci",
        keeper: "agent:orchestrator",
        purpose: "How long CI takes.",
        type: "metric",
      },
    ],
    commandId,
    projectId: "project_01",
    purpose: "What this release contains.",
    slug,
    title: "Release",
  },
});

/** The kind and payload of each Page event, oldest first. */
export const pageEvents = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT event_type AS kind, payload_json AS payload FROM domain_events
       WHERE event_type LIKE 'project.page.%' ORDER BY rowid`,
    )
    .all()
    .map((row) => {
      const payload: unknown = JSON.parse(String(row.payload));
      return { kind: String(row.kind), payload };
    });

/** An orchestrator Session of `project_01` whose own credential the Node checks. */
export const NOTES_SESSION = {
  actorId: "actor_local_user",
  projectId: "project_01",
  role: "orchestrator",
  sessionId: "session_worktree",
} as const;

/** A Session row in a Workspace no Session list of the Home shows, as a worktree Session's is. */
export const seedTitledSession = (
  database: DatabaseSync,
  sessionId: string,
  title: string,
): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, title, revision, created_at, updated_at)
       VALUES (?, 'workspace_worktree', 1, 'pi', 'pi-rpc', 'running', ?, 1, ?, ?)`,
    )
    .run(sessionId, title, sessionTestRecordedAt, sessionTestRecordedAt);
  database.exec("PRAGMA foreign_keys = ON");
};

const ROUTINE_ID = `routine_${"a".repeat(32)}`;
const FIRE_ID = `fire_${"b".repeat(32)}`;

/** The paused routine "Morning digest" and its fire launching in `sessionId`. */
const seedRoutineFire = (database: DatabaseSync, sessionId: string): void => {
  const at = sessionTestRecordedAt;
  database
    .prepare(
      `INSERT INTO routines(routine_id, name, once_at, project_id, executor,
         prompt, state, confirmed_by, revision, created_at, updated_at)
       VALUES (?, 'Morning digest', ?, 'project_01', 'claude-code', 'Go.',
         'paused', 'actor_local_user', 1, ?, ?)`,
    )
    .run(ROUTINE_ID, at, at, at);
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome,
         session_id, recorded_at, updated_at)
       VALUES (?, ?, ?, 'launching', ?, ?, ?)`,
    )
    .run(FIRE_ID, ROUTINE_ID, at, sessionId, at, at);
};

/** A turn in `sessionId`; a running one carries its runtime turn. */
const seedTurn = (
  database: DatabaseSync,
  turn: {
    readonly commandId: string;
    readonly sessionId: string;
    readonly state: "queued" | "running";
    readonly turnId: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, revision, session_revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Go.', NULLIF(?, ''), 1, 1, ?, ?)`,
    )
    .run(
      turn.turnId,
      turn.sessionId,
      turn.commandId,
      turn.state,
      turn.state === "running" ? `runtime_${turn.turnId}` : "",
      sessionTestRecordedAt,
      sessionTestRecordedAt,
    );
};

/**
 * The routine "Morning digest" and the first turn its fire sent to
 * `sessionId`, as its scheduler leaves them: the turn's command id is the
 * fire's id plus `.send`, and `sender` (the scheduler by default) sent it.
 */
export const seedRoutineTurn = (
  database: DatabaseSync,
  input: {
    readonly sender?: string;
    readonly sessionId: string;
    readonly state: "queued" | "running";
  },
): string => {
  const commandId = `${FIRE_ID}.send`;
  database.exec("PRAGMA foreign_keys = OFF");
  seedRoutineFire(database, input.sessionId);
  seedTurn(database, { ...input, commandId, turnId: "turn_fire" });
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
         result_json, event_cursor, created_at, actor_id, target_type, target_id)
       VALUES (?, 'receipt_fire', 'turn.send', 'sha256:test', '{}', 1, ?, ?, 'session', ?)`,
    )
    .run(
      commandId,
      sessionTestRecordedAt,
      input.sender ?? nodeAutomationActorId("routine-scheduler", ROUTINE_ID),
      input.sessionId,
    );
  database.exec("PRAGMA foreign_keys = ON");
  return ROUTINE_ID;
};

/** A person's turn running in `sessionId`. */
export const seedPersonTurn = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  seedTurn(database, {
    commandId: "command_person_turn",
    sessionId,
    state: "running",
    turnId: "turn_person",
  });
  database.exec("PRAGMA foreign_keys = ON");
};

/** A markdown block; `keeper` stays out unless given. */
export const noteBlock = (
  id: string,
  keeper?: string,
): ProjectPageBlockDefinition => ({
  body: { text: "Draft." },
  id,
  purpose: "What the release says.",
  type: "markdown",
  ...(keeper === undefined ? {} : { keeper }),
});

/** The Page `notes` with `blocks`. */
export const createNotes = (
  blocks: readonly ProjectPageBlockDefinition[],
): ProjectPageRequest => ({
  method: "project.page.create",
  parameters: {
    blocks,
    commandId: `command_create_${blocks.map(({ id }) => id).join("_")}`,
    projectId: "project_01",
    purpose: "The release notes an agent keeps.",
    slug: "notes",
    title: "Notes",
  },
});

export const createdPageId = (result: ProjectPageResult): string => {
  if (result.method !== "project.page.create") throw new Error(result.method);
  return result.receipt.target.id;
};

/** The Page as show, list and history read it: the shown Page, its listed author and each revision's author. */
export const readsOf = (store: PageTestStore, pageId: string) =>
  Effect.gen(function* () {
    const shown = yield* store.run({
      method: "project.page.show",
      parameters: { pageId, projectId: "project_01" },
    });
    const listed = yield* store.run({
      method: "project.page.list",
      parameters: { projectId: "project_01" },
    });
    const history = yield* store.run({
      method: "project.page.history",
      parameters: { pageId, projectId: "project_01" },
    });
    if (
      shown.method !== "project.page.show" ||
      listed.method !== "project.page.list" ||
      history.method !== "project.page.history"
    )
      throw new Error("reads");
    return {
      history: history.entries.map(({ actor }) => actor),
      listed: listed.pages.find(({ id }) => id === pageId)?.updatedBy,
      shown: shown.page,
    };
  });
