import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_DEFAULT_STALE_ERROR_CODE,
  type SessionCreateParameters,
  type SessionDefaultsShowParameters,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../testing/connection-access.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database.js";

import { createSession } from "./create.js";
import { readSessionDefaults } from "./defaults.js";
import { sessionCreateRequestDigest } from "./record/index.js";

const person = "actor_local_user";

const refusalCode = (read: () => unknown): string | undefined => {
  try {
    read();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error.code;
    throw error;
  }
  return undefined;
};

describe("session defaults", () => {
  let database: DatabaseSync;
  let commands = 0;

  const account = (name: string): string => {
    const connectionId = seedTestConnection(database, name);
    grantTestConnection(database, connectionId, {
      id: "project_01",
      kind: "project",
    });
    return connectionId;
  };

  const create = (
    selection: Omit<
      SessionCreateParameters,
      "commandId" | "expectedRevision" | "workspaceId"
    >,
    actorId = person,
  ) => {
    commands += 1;
    const parameters = {
      ...selection,
      commandId: `command_defaults_${String(commands)}`,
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

  const read = (parameters: SessionDefaultsShowParameters, actorId = person) =>
    readSessionDefaults(database, { actorId, parameters });

  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedSessionTestWorkspace(database, {
      projectId: "project_02",
      revision: 1n,
      workspaceId: "workspace_02",
    });
  });

  afterEach(() => {
    database.close();
  });

  it("answers the Project of a Workspace or a Project, and refuses one it does not hold", () => {
    expect(read({ workspaceId: "workspace_01" })).toEqual({
      method: "session.defaults.show",
      projectId: "project_01",
    });
    expect(read({ projectId: "project_02" })).toEqual({
      method: "session.defaults.show",
      projectId: "project_02",
    });
    expect(refusalCode(() => read({ projectId: "project_missing" }))).toBe(
      "resource_not_found",
    );
    expect(refusalCode(() => read({ workspaceId: "workspace_missing" }))).toBe(
      "resource_not_found",
    );
  });

  it("keeps the last-used harness, account and effort per Project and person", () => {
    const work = account("codex-work");
    expect(read({ workspaceId: "workspace_01" }).executor).toBeUndefined();
    create({ connectionId: work, effort: "high" });
    expect(read({ workspaceId: "workspace_01" }).executor).toEqual({
      connectionId: work,
      effort: "high",
      kind: "codex-cli",
    });
    create({ effort: "low", executor: "codex-cli" });
    expect(read({ projectId: "project_01" }).executor).toEqual({
      connectionId: work,
      effort: "low",
      kind: "codex-cli",
    });
    create({});
    expect(read({ projectId: "project_01" }).executor?.effort).toBe("low");
    create({ connectionId: work, effort: "xhigh" }, "actor_other");
    expect(read({ projectId: "project_01" }).executor?.effort).toBe("low");
    expect(
      read({ projectId: "project_01" }, "actor_other").executor?.effort,
    ).toBe("xhigh");
    expect(read({ projectId: "project_02" }).executor).toBeUndefined();
  });

  it("names a default whose account no longer takes Sessions, never another account", () => {
    const work = account("codex-work");
    account("codex-spare");
    create({ connectionId: work });
    database
      .prepare(
        "UPDATE connections SET state = 'disabled', revision = revision + 1 WHERE connection_id = ?",
      )
      .run(work);
    expect(refusalCode(() => read({ workspaceId: "workspace_01" }))).toBe(
      SESSION_DEFAULT_STALE_ERROR_CODE,
    );
    expect(() => read({ workspaceId: "workspace_01" })).toThrow(work);
  });
});
