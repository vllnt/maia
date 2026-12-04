import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../testing/database.js";

import { createSession } from "./create.js";
import { listSessionEvents } from "./events.js";
import { pinSession } from "./pin.js";
import {
  listSessions,
  sessionCreateRequestDigest,
  sessionPinRequestDigest,
  showSession,
} from "./record/index.js";

const actorId = "actor_local_user";
const pinnedAt = "2026-08-10T08:00:10.000Z";

const create = (database: DatabaseSync): string => {
  const parameters = {
    commandId: "command_create",
    expectedRevision: "0",
    workspaceId: "workspace_01",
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

const pin = (
  database: DatabaseSync,
  parameters: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly pinned: boolean;
    readonly sessionId: string;
  },
  at = pinnedAt,
) =>
  pinSession(
    database,
    { actorId, parameters, requestDigest: sessionPinRequestDigest(parameters) },
    at,
  );

describe("Session pins", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
  });

  afterEach(() => {
    database.close();
  });

  it("pins at the current revision with a receipt, an event and a replay", () => {
    const sessionId = create(database);
    expect(showSession(database, sessionId).session.pinnedAt).toBeUndefined();
    const parameters = {
      commandId: "command_pin",
      expectedRevision: "1",
      pinned: true,
      sessionId,
    };
    const pinned = pin(database, parameters);
    expect([
      pinned.delivery,
      pinned.session.pinnedAt,
      pinned.session.revision,
      pinned.receipt.method,
    ]).toEqual(["new", pinnedAt, "2", "session.pin"]);
    expect(pin(database, parameters)).toMatchObject({
      delivery: "duplicate",
      session: { pinnedAt, revision: "2" },
    });
    expect(showSession(database, sessionId).session.pinnedAt).toBe(pinnedAt);
    const events = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 8,
      sessionId,
    });
    expect(events.items.map((event) => event.eventType)).toEqual([
      "session.created",
      "session.pinned",
    ]);
    expect(events.items[1]?.payload).toEqual({ pinned: true });
  });

  it("keeps the first pin time on a second pin and clears it on unpin", () => {
    const sessionId = create(database);
    pin(database, {
      commandId: "command_pin_1",
      expectedRevision: "1",
      pinned: true,
      sessionId,
    });
    const again = pin(
      database,
      {
        commandId: "command_pin_2",
        expectedRevision: "2",
        pinned: true,
        sessionId,
      },
      "2026-08-10T09:00:00.000Z",
    );
    expect(again.session.pinnedAt).toBe(pinnedAt);
    const unpinned = pin(database, {
      commandId: "command_unpin",
      expectedRevision: "3",
      pinned: false,
      sessionId,
    });
    expect(unpinned.session.pinnedAt).toBeUndefined();
    expect(showSession(database, sessionId).session.pinnedAt).toBeUndefined();
  });

  it("refuses a stale revision and a missing Session", () => {
    const sessionId = create(database);
    pin(database, {
      commandId: "command_pin_1",
      expectedRevision: "1",
      pinned: true,
      sessionId,
    });
    expect(() =>
      pin(database, {
        commandId: "command_pin_stale",
        expectedRevision: "1",
        pinned: false,
        sessionId,
      }),
    ).toThrow(/revision changed before the pin: it is now 2/u);
    expect(() =>
      pin(database, {
        commandId: "command_pin_missing",
        expectedRevision: "1",
        pinned: true,
        sessionId: "session_missing",
      }),
    ).toThrow(/session was not found/u);
  });

  it("lists the pin and the archive time on every read of the Session", () => {
    const sessionId = create(database);
    pin(database, {
      commandId: "command_pin",
      expectedRevision: "1",
      pinned: true,
      sessionId,
    });
    database
      .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
      .run("2026-08-10T10:00:00.000Z", sessionId);
    const listed = listSessions(database, {});
    expect(listed.items.find(({ id }) => id === sessionId)).toMatchObject({
      archivedAt: "2026-08-10T10:00:00.000Z",
      pinnedAt,
    });
  });
});
