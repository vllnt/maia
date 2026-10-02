import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../testing/database.js";

import { createSession } from "./create.js";
import { listSessionEvents } from "./events.js";
import { sessionCreateRequestDigest } from "./record/index.js";

const actorId = "actor_local_user";

describe("session event pagination", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
  });

  it("keeps session-local cursors isolated and exposes global cursors", () => {
    const create = (commandId: string) => {
      const parameters = {
        commandId,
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
      );
    };
    const first = create("command_session_first");
    const second = create("command_session_second");
    const firstEvents = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 32,
      sessionId: first.session.id,
    });
    const secondEvents = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 32,
      sessionId: second.session.id,
    });

    expect(firstEvents).toMatchObject({
      headSessionCursor: "1",
      items: [{ globalCursor: "1", sessionCursor: "1" }],
    });
    expect(secondEvents).toMatchObject({
      headSessionCursor: "1",
      items: [{ globalCursor: "2", sessionCursor: "1" }],
    });
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "1",
        limit: 32,
        sessionId: first.session.id,
      }).items,
    ).toEqual([]);
    expect(() =>
      listSessionEvents(database, {
        afterSessionCursor: "2",
        limit: 32,
        sessionId: first.session.id,
      }),
    ).toThrow(
      expect.objectContaining({ code: "storage_conflict", retryable: false }),
    );
  });

  it.each([
    {
      label: "wrong runtime",
      payload: {
        projectId: "project_01",
        runtime: "other",
        workspaceId: "workspace_01",
        workspaceRevision: "2",
      },
    },
    {
      label: "mismatched workspace",
      payload: {
        profile: "pi-rpc",
        projectId: "project_01",
        runtime: "pi",
        workspaceId: "workspace_other",
        workspaceRevision: "2",
      },
    },
    {
      label: "mismatched present profile",
      payload: {
        profile: "codex",
        projectId: "project_01",
        runtime: "pi",
        workspaceId: "workspace_01",
        workspaceRevision: "2",
      },
    },
    {
      label: "excess payload field",
      payload: {
        extra: true,
        profile: "pi-rpc",
        projectId: "project_01",
        runtime: "pi",
        workspaceId: "workspace_01",
        workspaceRevision: "2",
      },
    },
  ])("fails closed on a persisted $label", ({ payload }) => {
    const parameters = {
      commandId: "command_session_corrupt",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const created = createSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionCreateRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    database
      .prepare(
        "UPDATE domain_events SET payload_json = ? WHERE aggregate_id = ?",
      )
      .run(JSON.stringify(payload), created.session.id);

    expect(() =>
      listSessionEvents(database, {
        afterSessionCursor: "0",
        limit: 32,
        sessionId: created.session.id,
      }),
    ).toThrow(NodeRuntimeError);
    try {
      listSessionEvents(database, {
        afterSessionCursor: "0",
        limit: 32,
        sessionId: created.session.id,
      });
    } catch (error) {
      expect(error).toMatchObject({ code: "storage_corrupt" });
    }
  });
});
