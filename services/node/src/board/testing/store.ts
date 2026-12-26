import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { BoardTaskClaimResult } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";

import { readRunTaskStates } from "../../run-ledger/index.js";
import { configureDatabase } from "../../storage/schema/index.js";
import { makeMigratedTestDatabaseFile } from "../../testing/database/index.js";
import {
  type BoardCaller,
  type BoardRequest,
  type BoardResult,
  isBoardDelegateRequest,
  isBoardThreadRequest,
} from "../contract/index.js";
import { type BoardStore, makeBoardStore } from "../store/index.js";
import type { BoardMint } from "../tasks/index.js";

export const AT = "2026-11-23T09:00:00.000Z";
export const WORKSPACE = "workspace_01";
export const OTHER_WORKSPACE = "workspace_02";
/** Two Agents of the Workspace's Project, and one of the other Workspace's. */
export const AGENT = `agent_${"a".repeat(32)}`;
export const OTHER_AGENT = `agent_${"b".repeat(32)}`;
export const ELSEWHERE_AGENT = `agent_${"c".repeat(32)}`;
/** An Agent of the Workspace's Project whose latest revision reads `disabled`. */
export const DISABLED_AGENT = `agent_${"e".repeat(32)}`;

export const OPERATOR: BoardCaller = {
  actorId: "actor_local_user",
  principal: { id: "actor_local_user", kind: "person" },
};

/** A worker Session's caller, as the Node builds it from the Session's credential. */
export const sessionCaller = (
  sessionId: string,
  workspaceId = WORKSPACE,
): BoardCaller => ({
  actorId: `actor_${sessionId}`,
  principal: OPERATOR.principal,
  session: { agent: "worker", sessionId, workspaceId },
});

/** Fixed ids and tokens: `name` keeps two stores' ids apart. */
export const countingMint = (name: string): BoardMint => {
  let next = 0;
  return {
    id: (prefix) => {
      next += 1;
      return `${prefix}_${name}${String(next).padStart(6, "0")}`;
    },
    token: () => {
      next += 1;
      return `token${name}${String(next).padStart(16, "0")}`;
    },
  };
};

const seed = (database: DatabaseSync): void => {
  [WORKSPACE, OTHER_WORKSPACE].forEach((workspaceId, index) => {
    const projectId = `project_0${String(index + 1)}`;
    const containerId = `container_0${String(index + 1)}`;
    database
      .prepare(
        "INSERT INTO containers(container_id, name, revision, created_at, updated_at) VALUES (?, 'P', 1, ?, ?)",
      )
      .run(containerId, AT, AT);
    database
      .prepare(
        "INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id) VALUES (?, 'P', 1, ?, ?, ?)",
      )
      .run(projectId, AT, AT, containerId);
    database
      .prepare(
        `INSERT INTO workspaces(workspace_id, project_id, name, kind, state, revision, created_at, updated_at)
         VALUES (?, ?, 'P', 'local-main', 'ready', 1, ?, ?)`,
      )
      .run(workspaceId, projectId, AT, AT);
  });
  seedAgents(database);
};

const AGENT_SPEC = JSON.stringify({
  accountableActorId: "actor_local_user",
  harness: "pi",
  instruction: "Work the board.",
  name: "Worker",
  placement: "local",
});

const insertAgentRevision = (
  database: DatabaseSync,
  agentId: string,
  [revision, state]: readonly [number, "active" | "disabled"],
): void => {
  database
    .prepare(
      `INSERT INTO agent_revisions(agent_id, revision, state, spec_json, content_digest, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(agentId, revision, state, AGENT_SPEC, `sha256:${"0".repeat(64)}`, AT);
};

/** Two active Agents of the Workspace's Project, a disabled one, and one of the other Workspace's. */
const seedAgents = (database: DatabaseSync): void => {
  [
    [AGENT, "project_01"],
    [OTHER_AGENT, "project_01"],
    [ELSEWHERE_AGENT, "project_02"],
    [DISABLED_AGENT, "project_01"],
  ].forEach(([agentId = "", projectId = ""]) => {
    database
      .prepare(
        "INSERT INTO agents(agent_id, project_id, created_at) VALUES (?, ?, ?)",
      )
      .run(agentId, projectId, AT);
    insertAgentRevision(database, agentId, [1, "active"]);
  });
  insertAgentRevision(database, DISABLED_AGENT, [2, "disabled"]);
};

export const insertSession = (
  database: DatabaseSync,
  sessionId: string,
  workspaceId = WORKSPACE,
): void => {
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at)
       VALUES (?, ?, 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(sessionId, workspaceId, AT, AT);
};

/** A running Session of the Workspace created from the Agent: its caller is `sessionCaller(sessionId)`. */
export const insertAgentSession = (
  database: DatabaseSync,
  sessionId: string,
  agentId: string,
): void => {
  insertSession(database, sessionId);
  database
    .prepare(
      "INSERT INTO session_agents(session_id, agent_id, agent_revision) VALUES (?, ?, 1)",
    )
    .run(sessionId, agentId);
};

const unsynced = (connection: DatabaseSync): DatabaseSync => {
  connection.exec("PRAGMA synchronous = OFF");
  return connection;
};

/** A real migrated database file; `open` adds another connection to it, as a second Node would hold. */
export const boardDatabase = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-board-"));
  const path = join(root, "node.sqlite");
  const open = (): DatabaseSync => {
    const connection = new DatabaseSync(path);
    configureDatabase(connection);
    return unsynced(connection);
  };
  const database = unsynced(makeMigratedTestDatabaseFile(path, AT));
  seed(database);
  const opened = [database];
  return {
    close: () => {
      opened.forEach((connection) => {
        connection.close();
      });
      rmSync(root, { force: true, recursive: true });
    },
    database,
    open: () => {
      const connection = open();
      opened.push(connection);
      return connection;
    },
  };
};

/** A store over its own connection and its own writer lock, as one Node holds; pass `semaphore` to hold that lock in a test. */
export const boardStore = (
  database: DatabaseSync,
  name: string,
  semaphore: Semaphore.Semaphore = Semaphore.makeUnsafe(1),
): BoardStore =>
  makeBoardStore({
    database,
    mint: countingMint(name),
    readLedgerRun: (runId) => readRunTaskStates(database, runId),
    semaphore,
  });

export const send = (
  store: BoardStore,
  caller: BoardCaller,
  request: BoardRequest,
): Effect.Effect<
  BoardResult,
  {
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
  }
> => {
  if (isBoardThreadRequest(request)) return store.thread(caller, request);
  if (isBoardDelegateRequest(request))
    return Effect.die("A delegation goes through executeDelegateRequest.");
  return request.method === "board.task.list" ||
    request.method === "board.task.show"
    ? store.read(caller, request)
    : store.mutate(caller, request);
};

export const expectMethod = <TMethod extends BoardResult["method"]>(
  result: BoardResult,
  method: TMethod,
): Extract<BoardResult, { readonly method: TMethod }> => {
  if (result.method !== method)
    throw new Error(`Expected ${method}, got ${result.method}.`);
  return result as Extract<BoardResult, { readonly method: TMethod }>;
};

export const claimResult = (result: BoardResult): BoardTaskClaimResult =>
  expectMethod(result, "board.task.claim");

/** The code and the message a refused request answers with. */
export const refusalOf = <TValue>(
  effect: Effect.Effect<
    TValue,
    { readonly code: string; readonly message: string }
  >,
): Effect.Effect<{ readonly code: string; readonly message: string }> =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ code, message }) => ({ code, message })),
    Effect.orElseSucceed(() => ({ code: "succeeded", message: "" })),
  );

export const codeOf = <TValue>(
  effect: Effect.Effect<TValue, { readonly code: string }>,
): Effect.Effect<string> =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.code),
    Effect.orElseSucceed(() => "succeeded"),
  );
