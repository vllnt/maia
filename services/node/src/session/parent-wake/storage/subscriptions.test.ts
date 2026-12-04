import type { DatabaseSync } from "node:sqlite";

import { DEFAULT_SESSION_GUARD_LIMITS } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  confirmProjectGuard,
  previewProjectGuard,
} from "../../../session-guard/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt as at,
} from "../../../testing/database.js";
import {
  createSession,
  sessionCreateRequestDigest,
} from "../../storage/index.js";

const operator = "actor_local_user";

/** A person raises the Project's depth guard to 2, so a Session may have a child. */
const allowChildren = (database: DatabaseSync) => {
  const parameters = {
    commandId: "command_guard_project_01",
    expectedRevision: "0" as const,
    limits: { ...DEFAULT_SESSION_GUARD_LIMITS, maxDepth: 2 },
    projectId: "project_01",
  };
  const preview = previewProjectGuard(
    database,
    { actorId: operator, parameters },
    at,
  );
  confirmProjectGuard(
    database,
    {
      actorId: operator,
      parameters: {
        ...parameters,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    },
    at,
  );
};

/** A Session through the real create path: top-level, or the child of `parentSessionId`. */
const create = (
  database: DatabaseSync,
  commandId: string,
  options: {
    readonly parentSessionId?: string;
    readonly wakeOnChildSettle?: boolean;
  } = {},
) => {
  const parameters = {
    commandId,
    expectedRevision: "0" as const,
    workspaceId: "workspace_01",
    ...(options.wakeOnChildSettle === undefined
      ? {}
      : { wakeOnChildSettle: options.wakeOnChildSettle }),
  };
  return createSession(
    database,
    {
      actorId: operator,
      parameters,
      ...(options.parentSessionId === undefined
        ? {}
        : { parentSessionId: options.parentSessionId }),
      requestDigest: sessionCreateRequestDigest(
        parameters,
        options.parentSessionId,
      ),
    },
    at,
  ).session.id;
};

const subscriptionsOf = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT subscription_id AS id, subscriber_session_id AS subscriber,
        target_type AS targetType, target_id AS targetId,
        topics_json AS topics, delivery, origin, state,
        created_at AS createdAt
      FROM subscriptions ORDER BY rowid`,
    )
    .all();

const count = (database: DatabaseSync, table: string): unknown =>
  database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();

describe("default subscription on child create (SUB-1)", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
    allowChildren(database);
  });
  afterEach(() => {
    database.close();
  });

  it("gives a new child of an opted-in parent its default subscription, before any event", () => {
    const parent = create(database, "command_parent", {
      wakeOnChildSettle: true,
    });
    const child = create(database, "command_child", {
      parentSessionId: parent,
    });

    expect(subscriptionsOf(database)).toEqual([
      {
        createdAt: at,
        delivery: "wake",
        id: `subscription_default_${child}`,
        origin: "default",
        state: "active",
        subscriber: parent,
        targetId: child,
        targetType: "session",
        topics: '["turn.settled","question","approval"]',
      },
    ]);
  });

  it("writes the subscription in the create transaction: a failed write leaves neither the child nor its subscription", () => {
    const parent = create(database, "command_parent", {
      wakeOnChildSettle: true,
    });
    database.exec(`CREATE TEMP TRIGGER refuse_subscription
      AFTER INSERT ON subscriptions
      BEGIN SELECT RAISE(ABORT, 'subscription write refused'); END`);

    expect(() =>
      create(database, "command_child", { parentSessionId: parent }),
    ).toThrow(/subscription write refused/u);
    expect(count(database, "sessions")).toEqual({ n: 1 });
    expect(count(database, "session_lineage")).toEqual({ n: 1 });
    expect(count(database, "subscriptions")).toEqual({ n: 0 });
  });

  it("gives none to a top-level Session or to the child of a parent that did not opt in", () => {
    const parent = create(database, "command_parent", {
      wakeOnChildSettle: false,
    });
    create(database, "command_child", { parentSessionId: parent });
    create(database, "command_top", { wakeOnChildSettle: true });

    expect(subscriptionsOf(database)).toEqual([]);
  });
});
