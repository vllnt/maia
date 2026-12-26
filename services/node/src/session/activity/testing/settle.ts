import { expect } from "vitest";

import { closeApproval, openApproval } from "../../../approval/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  showSession,
  startSession,
} from "../../storage/index.js";
import {
  sessionCreateRequestDigest,
  sessionLifecycleRequestDigest,
  sessionStartRequestDigest,
} from "../../storage/record/index.js";
import {
  claimNextQueuedTurn,
  markTurnRunning,
  sendTurn,
  turnSendRequestDigest,
} from "../../turn/storage/index.js";
import {
  markSessionActivity,
  readSessionActivity,
  readSessionStatus,
} from "../index.js";

export const actorId = "actor_local_user";
export const at = (second: number): string =>
  `2026-08-10T08:00:${String(second).padStart(2, "0")}.000Z`;
export const EXPIRES = "2026-08-10T09:00:00.000Z";

/** The SQLite handle the Session test database hands out. */
type SettleDatabase = ReturnType<typeof makeSessionTestDatabase>;

type Announcement = {
  readonly approvalId?: string;
  readonly commandId?: string;
  readonly from: string;
  readonly to: string;
};

export const announced = (
  database: SettleDatabase,
  sessionId: string,
): readonly Announcement[] =>
  database
    .prepare(
      `SELECT payload_json AS payloadJson, command_id AS commandId FROM domain_events
       WHERE aggregate_type = 'session-activity' AND aggregate_id = ?
       ORDER BY aggregate_sequence`,
    )
    .all(sessionId)
    .map((row) => {
      const payload = JSON.parse(String(row.payloadJson)) as {
        approvalId?: string;
        from: null | string;
        to: string;
      };
      return {
        ...(payload.approvalId === undefined
          ? {}
          : { approvalId: payload.approvalId }),
        ...(typeof row.commandId === "string"
          ? { commandId: row.commandId }
          : {}),
        from: String(payload.from),
        to: payload.to,
      };
    });

export const trail = (
  database: SettleDatabase,
  sessionId: string,
): readonly string[] =>
  announced(database, sessionId).map(
    (event) =>
      `${event.from}>${event.to}${event.approvalId === undefined ? "" : `(${event.approvalId})`}`,
  );

export const statusTrail = (
  database: SettleDatabase,
  sessionId: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT payload_json AS payloadJson FROM domain_events
       WHERE aggregate_type = 'session-status' AND aggregate_id = ?
       ORDER BY aggregate_sequence`,
    )
    .all(sessionId)
    .map((row) => {
      const payload = JSON.parse(String(row.payloadJson)) as {
        approvalId?: string;
        from: null | string;
        to: string;
      };
      return `${String(payload.from)}>${payload.to}${payload.approvalId === undefined ? "" : `(${payload.approvalId})`}`;
    });

export const checkpoint = (
  database: SettleDatabase,
  sessionId: string,
): string => {
  const row = database
    .prepare(
      "SELECT activity, activity_approval_id AS approvalId FROM sessions WHERE session_id = ?",
    )
    .get(sessionId);
  return `${String(row?.activity)}:${String(row?.approvalId ?? "")}`;
};

/** The database and Session one test works on; each test opens its own. */
export type SettleWorld = {
  readonly database: SettleDatabase;
  readonly sessionId: string;
};

/** Read on each call: every test opens a new database. */
type World = () => SettleWorld;

export const openSettleWorld = (): SettleWorld => {
  const database = makeSessionTestDatabase();
  seedSessionTestPrimaryCheckout(database, {
    path: "/workspace/project",
    workspaceId: "workspace_01",
  });
  const createParameters = {
    commandId: "command_create",
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;
  const sessionId = createSession(
    database,
    {
      actorId,
      parameters: createParameters,
      requestDigest: sessionCreateRequestDigest(createParameters),
    },
    sessionTestRecordedAt,
  ).session.id;
  return { database, sessionId };
};

const liveIn =
  (world: World) =>
  (now = at(59)) => {
    const { database, sessionId } = world();
    return readSessionActivity(database, sessionId, now);
  };

const expectSettledIn = (world: World) => (): void => {
  const { database, sessionId } = world();
  const value = readSessionActivity(database, sessionId, at(59));
  expect(checkpoint(database, sessionId)).toBe(
    `${String(value?.activity)}:${value?.approvalId ?? ""}`,
  );
};

const trailFromIn = (world: World) => (skip: number) => {
  const { database, sessionId } = world();
  return statusTrail(database, sessionId).slice(skip);
};

const liveStatusIn = (world: World) => () => {
  const { database, sessionId } = world();
  return readSessionStatus(database, sessionId, at(59));
};

const questionOptions = (summary: string) => ({
  options: [
    { label: `${summary} A`, optionId: "option_1" },
    { label: `${summary} B`, optionId: "option_2" },
  ],
});

const askIn =
  (world: World) =>
  (
    approvalId: string,
    now: string,
    { expiresAt = EXPIRES, kind = "command", summary = "run it" } = {},
  ) => {
    const { database, sessionId } = world();
    return openApproval(
      database,
      {
        approvalId,
        executor: "codex-cli",
        forSessionOffered: false,
        kind,
        sessionId,
        summary,
        turnId: "turn_x",
        workspaceId: "workspace_01",
        ...(kind === "question" ? questionOptions(summary) : {}),
      } as never,
      { expiresAt, now },
    );
  };

const closeIn =
  (world: World) =>
  (
    approvalId: string,
    now: string,
    status: "cancelled" | "expired" = "cancelled",
  ): void => {
    closeApproval(world().database, {
      approvalId,
      now,
      reason: "test",
      status,
    });
  };

const queueStart = (database: SettleDatabase, sessionId: string): void => {
  const parameters = {
    commandId: "command_start",
    expectedRevision: "1",
    sessionId,
  } as const;
  startSession(
    database,
    {
      actorId,
      parameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(parameters),
    },
    at(1),
  );
};

const activateIn = (world: World) => (): void => {
  const { database, sessionId } = world();
  queueStart(database, sessionId);
  claimQueuedSessionActivation(database, sessionId, at(2));
  completeSessionActivation(
    database,
    {
      executableVersion: "0.147.0",
      runtimeSessionId: "runtime_session",
      runtimeThreadId: "runtime_thread",
      sessionId,
    },
    at(3),
  );
};

const revisionIn = (world: World) => (): string => {
  const { database, sessionId } = world();
  return showSession(database, sessionId).session.revision;
};

const sendIn =
  (world: World) =>
  (commandId: string, expectedRevision: string): string => {
    const { database, sessionId } = world();
    const parameters = {
      commandId,
      expectedRevision,
      input: { text: "Prompt", type: "text" },
      sessionId,
    } as const;
    return sendTurn(
      database,
      { actorId, parameters, requestDigest: turnSendRequestDigest(parameters) },
      at(4),
    ).turn.id;
  };

type Send = ReturnType<typeof sendIn>;

/** A session with a running turn, ready for approvals. */
const runningIn =
  (world: World, activate: () => void, send: Send) => (): string => {
    const { database, sessionId } = world();
    activate();
    const turnId = send("command_send", "3");
    claimNextQueuedTurn(database, sessionId, at(5));
    markTurnRunning(database, { runtimeTurnId: "runtime_1", turnId }, at(6));
    return turnId;
  };

const touchIn =
  (world: World) =>
  (now: string): void => {
    const { database, sessionId } = world();
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run(sessionId);
    markSessionActivity(database, sessionId, now);
  };

const lifecycleIn =
  (world: World) =>
  (method: "session.resume" | "session.stop", commandId: string) => {
    const { database, sessionId } = world();
    const parameters = {
      commandId,
      expectedRevision: showSession(database, sessionId).session.revision,
      sessionId,
    };
    return {
      actorId,
      parameters,
      requestDigest: sessionLifecycleRequestDigest(method, parameters),
    };
  };

const inboxItemsIn = (world: World) => () =>
  world()
    .database.prepare(
      "SELECT kind, session_id AS sessionId, turn_id AS turnId, state FROM inbox_items ORDER BY created_at, kind",
    )
    .all();

/** The reads, commands and approvals the Session activity tests share. */
export const settleHelpers = (world: World) => {
  const activate = activateIn(world);
  const send = sendIn(world);
  return {
    activate,
    ask: askIn(world),
    close: closeIn(world),
    expectSettled: expectSettledIn(world),
    inboxItems: inboxItemsIn(world),
    lifecycle: lifecycleIn(world),
    live: liveIn(world),
    liveStatus: liveStatusIn(world),
    revision: revisionIn(world),
    running: runningIn(world, activate, send),
    send,
    touch: touchIn(world),
    trailFrom: trailFromIn(world),
  };
};
