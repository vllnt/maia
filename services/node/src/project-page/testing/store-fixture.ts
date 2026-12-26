import type { DatabaseSync } from "node:sqlite";

import type {
  ProjectPageBlockDefinition,
  ProjectPagePatchOp,
} from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";

import {
  type StoreConnection,
  storeConnection,
} from "../../storage/transaction/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestProject,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import {
  makeProjectPageDatabaseOperations,
  type ProjectPageSessionPrincipal,
} from "../database-operations.js";
import { sessionPageCaller } from "../home/index.js";
import { homePageId, insertHomePage } from "../home/index.js";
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
  /** The Page rows' store port on the same connection. */
  readonly store: StoreConnection;
};

/**
 * The Node's migrated database with `project_01` and `project_02`, each with
 * the Home the migration gives an existing Project, and the Page operations
 * with deterministic Page ids.
 */
export const makePageTestStore = Effect.gen(function* () {
  const database = makeSessionTestDatabase();
  seedSessionTestProject(database, "project_02");
  insertHomePage(
    storeConnection(database),
    "project_01",
    sessionTestRecordedAt,
  );
  insertHomePage(
    storeConnection(database),
    "project_02",
    sessionTestRecordedAt,
  );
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
    store: storeConnection(database),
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
  storeConnection(database)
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
