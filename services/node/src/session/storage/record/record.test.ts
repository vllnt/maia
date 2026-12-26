import type { DatabaseSync } from "node:sqlite";

import { DEFAULT_SESSION_GUARD_LIMITS } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  confirmProjectGuard,
  previewProjectGuard,
} from "../../../session-guard/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt as at,
} from "../../../testing/database/index.js";
import { createSession } from "../index.js";

import { listSessions, showSession } from "./queries.js";
import { sessionCreateRequestDigest } from "./request-digest.js";

const operator = "actor_local_user";

/** A person raises a Project's depth guard to 2, so a Session principal may create a child. */
const allowChildren = (database: DatabaseSync, projectId: string) => {
  const parameters = {
    commandId: `command_guard_${projectId}`,
    expectedRevision: "0" as const,
    limits: { ...DEFAULT_SESSION_GUARD_LIMITS, maxDepth: 2 },
    projectId,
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

/** A top-level Session, or a child a Session principal created (`session_lineage`). */
const create = (
  database: DatabaseSync,
  commandId: string,
  placement: {
    readonly parentSessionId?: string;
    readonly workspaceId?: string;
  } = {},
) => {
  const parameters = {
    commandId,
    expectedRevision: "0" as const,
    workspaceId: placement.workspaceId ?? "workspace_01",
  };
  return createSession(
    database,
    {
      actorId: operator,
      parameters,
      ...(placement.parentSessionId === undefined
        ? {}
        : { parentSessionId: placement.parentSessionId }),
      requestDigest: sessionCreateRequestDigest(
        parameters,
        placement.parentSessionId,
      ),
    },
    at,
  );
};

/** A child the removed `session.spawn` made, as a stored `session_spawns` row (D-338). */
const spawn = (
  database: DatabaseSync,
  commandId: string,
  placement: {
    readonly parentSessionId: string;
    readonly workspaceId?: string;
  },
) => {
  const { id } = create(
    database,
    commandId,
    placement.workspaceId === undefined
      ? {}
      : { workspaceId: placement.workspaceId },
  ).session;
  database
    .prepare(
      `INSERT INTO session_spawns(
        child_session_id, parent_session_id, harness, command_id, created_at
      ) VALUES (?, ?, 'maia-agent', ?, ?)`,
    )
    .run(id, placement.parentSessionId, commandId, at);
  return showSession(database, id);
};

const idsOf = (page: { readonly items: readonly { readonly id: string }[] }) =>
  page.items.map(({ id }) => id);

describe("a Session's parent", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedSessionTestWorkspace(database, {
      projectId: "project_02",
      revision: 1n,
      workspaceId: "workspace_02",
    });
    allowChildren(database, "project_01");
    allowChildren(database, "project_02");
  });
  afterEach(() => {
    database.close();
  });

  it("is carried by a spawned child and by a created child, and absent on a top-level Session", () => {
    const top = create(database, "command_top");
    const spawned = spawn(database, "command_spawned", {
      parentSessionId: top.session.id,
    });
    const created = create(database, "command_created", {
      parentSessionId: top.session.id,
    });
    [spawned.session, created.session].forEach((record) => {
      expect(record.parentSessionId).toBe(top.session.id);
      expect(showSession(database, record.id).session.parentSessionId).toBe(
        top.session.id,
      );
    });
    expect(
      listSessions(database, {}).items.map((item) => item.parentSessionId),
    ).toEqual([undefined, top.session.id, top.session.id]);
    expect(top.session).not.toHaveProperty("parentSessionId");
    expect(showSession(database, top.session.id).session).not.toHaveProperty(
      "parentSessionId",
    );
    expect(listSessions(database, {}).items[0]).not.toHaveProperty(
      "parentSessionId",
    );
  });

  it("lists exactly the direct children of one Session, whichever way each was made", () => {
    const top = create(database, "command_top");
    const otherTop = create(database, "command_other_top");
    const spawned = spawn(database, "command_spawned", {
      parentSessionId: top.session.id,
    });
    spawn(database, "command_other_spawned", {
      parentSessionId: otherTop.session.id,
    });
    const created = create(database, "command_created", {
      parentSessionId: top.session.id,
    });
    create(database, "command_other_created", {
      parentSessionId: otherTop.session.id,
    });
    const grandchild = spawn(database, "command_grandchild", {
      parentSessionId: created.session.id,
    });
    const children = listSessions(database, {
      parentSessionId: top.session.id,
    });
    expect(idsOf(children)).toEqual([spawned.session.id, created.session.id]);
    expect(
      children.items.every((item) => item.parentSessionId === top.session.id),
    ).toBe(true);
    expect(
      idsOf(listSessions(database, { parentSessionId: created.session.id })),
    ).toEqual([grandchild.session.id]);
    expect(
      idsOf(listSessions(database, { parentSessionId: grandchild.session.id })),
    ).toEqual([]);
  });

  it("filters before the page is cut and keeps the cursor", () => {
    const top = create(database, "command_top");
    create(database, "command_unrelated");
    const first = spawn(database, "command_first", {
      parentSessionId: top.session.id,
    });
    create(database, "command_unrelated_second");
    const second = create(database, "command_second", {
      parentSessionId: top.session.id,
    });
    const page = listSessions(database, {
      limit: 1,
      parentSessionId: top.session.id,
    });
    expect(idsOf(page)).toEqual([first.session.id]);
    expect(page.nextCursor).toBeDefined();
    expect(
      idsOf(
        listSessions(database, {
          afterCursor: page.nextCursor,
          parentSessionId: top.session.id,
        }),
      ),
    ).toEqual([second.session.id]);
  });

  it("lists nothing, without an error, for an unknown parent or one without children", () => {
    const top = create(database, "command_top");
    expect(
      listSessions(database, { parentSessionId: "session_unknown" }),
    ).toEqual({ items: [], method: "session.list" });
    expect(listSessions(database, { parentSessionId: top.session.id })).toEqual(
      { items: [], method: "session.list" },
    );
  });

  it("never lists a child of a Session outside the Project the caller scoped to", () => {
    const top = create(database, "command_top");
    const otherTop = create(database, "command_other_top", {
      workspaceId: "workspace_02",
    });
    const otherSpawned = spawn(database, "command_other_spawned", {
      parentSessionId: otherTop.session.id,
      workspaceId: "workspace_02",
    });
    const otherCreated = create(database, "command_other_created", {
      parentSessionId: otherTop.session.id,
      workspaceId: "workspace_02",
    });
    expect(
      idsOf(
        listSessions(database, {
          parentSessionId: otherTop.session.id,
          projectId: "project_02",
        }),
      ),
    ).toEqual([otherSpawned.session.id, otherCreated.session.id]);
    expect(
      listSessions(database, {
        parentSessionId: otherTop.session.id,
        projectId: "project_01",
      }).items,
    ).toEqual([]);
    expect(
      listSessions(database, {
        parentSessionId: top.session.id,
        projectId: "project_02",
      }).items,
    ).toEqual([]);
  });
});
