import type { DatabaseSync } from "node:sqlite";

import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  startSession,
} from "../../session/storage/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../../session/storage/record/index.js";
import {
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../database/index.js";

const actorId = "actor_local_user";

/** What a test Session takes at creation beyond the defaults. */
type ReadySessionOptions = { readonly wakeOnChildSettle?: boolean };

const createTestSession = (
  database: DatabaseSync,
  suffix: string,
  options: ReadySessionOptions,
): string => {
  const parameters = {
    commandId: `command_session_create_for_turn${suffix}`,
    expectedRevision: "0",
    workspaceId: "workspace_01",
    ...options,
  } as const;
  return createSession(
    database,
    {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    sessionTestRecordedAt,
  ).session.id;
};

const startTestSession = (
  database: DatabaseSync,
  sessionId: string,
  suffix: string,
): void => {
  const parameters = {
    commandId: `command_session_start_for_turn${suffix}`,
    expectedRevision: "1",
    sessionId,
  } as const;
  startSession(
    database,
    {
      actorId,
      maximumActiveSessions: 64,
      parameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(parameters),
    },
    "2026-08-10T08:00:01.000Z",
  );
};

/**
 * A running Session with a ready runtime, the state a turn needs. The first
 * Session of a database seeds its checkout; a `suffix` adds another beside it.
 */
export const makeReadySession = (
  database: DatabaseSync,
  suffix = "",
  options: ReadySessionOptions = {},
): string => {
  if (suffix === "")
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
  const sessionId = createTestSession(database, suffix, options);
  startTestSession(database, sessionId, suffix);
  claimQueuedSessionActivation(database, sessionId, "2026-08-10T08:00:02.000Z");
  completeSessionActivation(
    database,
    {
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_turn${suffix}`,
      runtimeThreadId: `runtime_thread_turn${suffix}`,
      sessionId,
    },
    "2026-08-10T08:00:03.000Z",
  );
  return sessionId;
};
