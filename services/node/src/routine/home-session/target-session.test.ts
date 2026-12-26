import type { DatabaseSync } from "node:sqlite";

import type { Routine } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import {
  seedTestAgent,
  seedTestAgentSession,
} from "../../testing/seeds/index.js";
import type { RoutineRequest } from "../index.js";
import {
  claimDue,
  claimFirst,
  create,
  preview,
  run,
  tick,
} from "../testing/store-fixture.js";

const agentId = `agent_${"1".repeat(32)}`;
const homeSessionId = "session_home";
const targetId = "session_target";
const nextId = "session_next";

/** A Session no Agent owns, in `workspaceId`. */
const insertSession = (
  database: DatabaseSync,
  sessionId: string,
  workspaceId = "workspace_01",
): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, ?, 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(sessionId, workspaceId, sessionTestRecordedAt, sessionTestRecordedAt);
  database.exec("PRAGMA foreign_keys = ON");
};

const archive = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
    .run(tick(), sessionId);

const targeting = (sessionId: string, extra: Record<string, string> = {}) => ({
  template: {
    mode: "continue",
    projectId: "project_01",
    prompt: "Check in.",
    sessionId,
    ...extra,
  },
});

/** The refusal of a target Session, by its code and the reason its message names. */
const unavailable = (sessionId: string, why: string) => ({
  code: "home_session_unavailable",
  message: `Session ${sessionId} ${why}; a routine sends only to a live Session of its own Project.`,
});

const previewUpdate = (
  database: DatabaseSync,
  routine: Routine,
  sessionId: string,
) => {
  const result = run(database, {
    method: "routine.update.preview",
    parameters: {
      commandId: `command_update_${sessionId}`,
      expectedRevision: routine.revision,
      routineId: routine.id,
      sessionId,
    },
  });
  if (result.method !== "routine.update.preview") throw new Error("preview");
  return result;
};

const confirmUpdate = (
  database: DatabaseSync,
  value: ReturnType<typeof previewUpdate>,
) => {
  const {
    actorId: _actor,
    changes: _changes,
    expiresAt: _expiresAt,
    issuedAt: _issuedAt,
    method: _method,
    name: _name,
    ...parameters
  } = value;
  const request: Extract<RoutineRequest, { method: "routine.update.confirm" }> =
    {
      method: "routine.update.confirm",
      parameters,
    };
  const result = run(database, request);
  if (result.method !== "routine.update.confirm") throw new Error("confirm");
  return result.routine;
};

describe("a routine that targets a Session", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedTestAgent(database, {
      agentId,
      homeSessionId,
      projectId: "project_01",
    });
    seedTestAgentSession(database, { agentId, sessionId: homeSessionId });
    insertSession(database, targetId);
    insertSession(database, nextId);
  });

  afterEach(() => {
    database.close();
  });

  it.each([
    ["without an Agent", {}],
    ["with an Agent whose home Session is another", { agentId }],
  ] as const)(
    "claims each fire with the exact Session it targets, %s",
    (_case, extra) => {
      const { routine } = create(
        database,
        "command_target",
        targeting(targetId, extra),
      );
      expect(routine.template).toEqual(targeting(targetId, extra).template);
      expect(claimFirst(database, routine.nextFireAt)).toMatchObject({
        homeSessionId: targetId,
        routineId: routine.id,
      });
    },
  );

  it("still continues an Agent's home Session when the routine targets none", () => {
    const { routine } = create(database, "command_home", {
      template: {
        agentId,
        mode: "continue",
        projectId: "project_01",
        prompt: "Go.",
      },
    });
    expect(claimFirst(database, routine.nextFireAt)).toMatchObject({
      homeSessionId,
    });
  });

  it.each(["explicit target", "Agent home"])(
    "refuses a host-authority Session used as the %s before keeping a preview",
    (kind) => {
      const hostAgentId = `agent_${"2".repeat(32)}`;
      const sessionId = "session_host";
      seedTestAgent(database, {
        agentId: hostAgentId,
        homeSessionId: sessionId,
        projectId: "project_01",
      });
      seedTestAgentSession(database, {
        agentId: hostAgentId,
        hostAuthority: true,
        sessionId,
      });
      const input = targeting(sessionId);
      const { sessionId: _session, ...template } = input.template;
      expect(() =>
        preview(
          database,
          "command_host",
          kind === "explicit target"
            ? input
            : { template: { ...template, agentId: hostAgentId } },
        ),
      ).toThrow(
        expect.objectContaining({
          code: "home_session_unavailable",
          message: expect.stringContaining("has host authority"),
        }),
      );
    },
  );

  it.each([
    ["session_missing", "does not exist"],
    [nextId, "is archived"],
    ["session_failed", "failed"],
    ["session_other", "belongs to another Project"],
  ] as const)("refuses a target %s that %s", (sessionId, why) => {
    seedSessionTestWorkspace(database, {
      projectId: "project_02",
      revision: 1n,
      workspaceId: "workspace_02",
    });
    insertSession(database, "session_other", "workspace_02");
    insertSession(database, "session_failed");
    database.exec(
      "UPDATE sessions SET state = 'failed' WHERE session_id = 'session_failed'",
    );
    archive(database, nextId);
    expect(() =>
      preview(database, "command_refused", targeting(sessionId)),
    ).toThrow(expect.objectContaining(unavailable(sessionId, why)));
  });

  it("fails a fire whose target was archived after the routine was created", () => {
    const { routine } = create(database, "command_target", targeting(targetId));
    archive(database, targetId);
    expect(claimDue(database, routine.nextFireAt)).toEqual({
      claimed: [],
      failed: [],
    });
    expect(
      database.prepare("SELECT outcome, reason FROM routine_fires").all(),
    ).toEqual([{ outcome: "failed", reason: "home_session_unavailable" }]);
  });

  it("moves its target through a preview and confirmation, and fires into the new Session", () => {
    const { routine } = create(database, "command_target", targeting(targetId));
    const previewed = previewUpdate(database, routine, nextId);
    expect(previewed.changes).toEqual({
      sessionId: { after: nextId, before: targetId },
    });
    const updated = confirmUpdate(database, previewed);
    expect(updated.template.sessionId).toBe(nextId);
    expect(claimFirst(database, updated.nextFireAt)).toMatchObject({
      homeSessionId: nextId,
    });
  });

  it("refuses to move the target onto an archived Session, onto the same one, or of a routine that targets none", () => {
    const { routine } = create(database, "command_target", targeting(targetId));
    archive(database, nextId);
    expect(() => previewUpdate(database, routine, nextId)).toThrow(
      expect.objectContaining(unavailable(nextId, "is archived")),
    );
    expect(() => previewUpdate(database, routine, targetId)).toThrow(
      expect.objectContaining({ code: "configuration_invalid" }),
    );
    const { routine: home } = create(database, "command_home", {
      template: {
        agentId,
        mode: "continue",
        projectId: "project_01",
        prompt: "Go.",
      },
    });
    expect(() => previewUpdate(database, home, targetId)).toThrow(
      expect.objectContaining({
        message: `Routine ${home.id} targets no Session; create a routine that targets the Session instead.`,
      }),
    );
  });
});
