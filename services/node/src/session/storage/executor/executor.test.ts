import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { describe, expect } from "vitest";

import type { NodeDatabaseResource } from "../../../storage/database/index.js";

import {
  actorId,
  createConnection,
  createGateway,
  createSession,
  registerWorkspace,
  run,
  startSession,
  withDatabase,
} from "./testing/executor-fixture.js";

describe("vendor executor Session bindings", () => {
  it("binds a Session to an enabled account and projects the executor", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const created = await createSession(database, {
        commandId: "command_executor_session",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      expect(created.session.executor).toEqual({
        connectionId: connection.connectionId,
        kind: "codex-cli",
      });
      const shown = await run(database.showSession(created.session.id));
      expect(shown.session.executor).toEqual(created.session.executor);
      expect(
        await run(database.readSessionIdentity(created.session.id)),
      ).toEqual({ profile: "codex", runtime: "codex" });
      const replay = await createSession(database, {
        commandId: "command_executor_session",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      expect(replay.delivery).toBe("duplicate");
      expect(replay.session).toEqual(created.session);
    });
  });

  it("fails closed for unknown or disabled accounts and plain Pi stays unbound", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      await expect(
        createSession(database, {
          commandId: "command_unknown",
          connectionId: "connection_x",
          workspaceId: workspaceId,
        }),
      ).rejects.toMatchObject({ code: "resource_not_found" });
      const connection = await createConnection(database);
      await run(
        database.executeConnectionRequest(actorId, {
          method: "connection.state.set",
          parameters: {
            commandId: "command_disable",
            connectionId: connection.connectionId,
            expectedRevision: "1",
            state: "disabled",
          },
        }),
      );
      await expect(
        createSession(database, {
          commandId: "command_disabled",
          connectionId: connection.connectionId,
          workspaceId: workspaceId,
        }),
      ).rejects.toMatchObject({ code: "configuration_invalid" });
      const pi = await createSession(database, {
        commandId: "command_pi",
        workspaceId: workspaceId,
      });
      expect(pi.session.executor).toBeUndefined();
    });
  });

  it("storage rejects unbound codex Sessions and binding edits", async () => {
    await withDatabase(async (database, paths) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const created = await createSession(database, {
        commandId: "command_bound",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      const raw = new DatabaseSync(paths.databasePath);
      try {
        expect(() => {
          raw.exec(`INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at)
            VALUES ('session_unbound', '${workspaceId}', 1, 'codex', 'codex', 'idle', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
        }).toThrow(/executor binding/u);
        expect(() => {
          raw.exec("DELETE FROM session_executor_bindings");
        }).toThrow(/immutable/u);
        expect(() => {
          raw.exec(
            `UPDATE session_executor_bindings SET connection_id = 'other' WHERE session_id = '${created.session.id}'`,
          );
        }).toThrow(/immutable/u);
      } finally {
        raw.close();
      }
    });
  });
});

const claudeConnection = (database: NodeDatabaseResource) =>
  createConnection(database, {
    commandId: "command_connection_claude",
    executor: "claude-code",
    name: "claude-work",
  });

describe("Session effort bindings", () => {
  it("binds an effort its executor kind supports and projects it everywhere", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const input = {
        commandId: "command_effort_codex",
        connectionId: connection.connectionId,
        effort: "ultra",
        workspaceId,
      } as const;
      const created = await createSession(database, input);
      expect(created.session.executor).toEqual({
        connectionId: connection.connectionId,
        effort: "ultra",
        kind: "codex-cli",
      });
      const shown = await run(database.showSession(created.session.id));
      expect(shown.session.executor).toEqual(created.session.executor);
      const replayed = await createSession(database, input);
      expect(replayed.delivery).toBe("duplicate");
      await expect(
        createSession(database, { ...input, effort: "max" }),
      ).rejects.toMatchObject({ code: "storage_conflict" });
      await startSession(database, created.session.id, "command_effort_start");
      const activations = await run(
        database.listSessionActivations("queued", 8),
      );
      expect(activations[0]?.executor).toEqual(created.session.executor);
    });
  });

  it("rejects an effort the account's executor kind lacks and creates nothing", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const claude = await claudeConnection(database);
      const input = {
        commandId: "command_effort_ultra",
        connectionId: claude.connectionId,
        workspaceId,
      } as const;
      await expect(
        createSession(database, { ...input, effort: "ultra" }),
      ).rejects.toMatchObject({
        code: "configuration_invalid",
        message: expect.stringContaining("low, medium, high, xhigh, max"),
      });
      const created = await createSession(database, {
        ...input,
        effort: "max",
      });
      expect(created.delivery).toBe("new");
      expect(created.session.executor?.effort).toBe("max");
    });
  });

  it("applies the effort to an auto-picked account and to a gateway's executor", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      await claudeConnection(database);
      const picked = await createSession(database, {
        commandId: "command_effort_auto",
        effort: "xhigh",
        executor: "claude-code",
        workspaceId,
      });
      expect(picked.session.executor).toMatchObject({
        effort: "xhigh",
        kind: "claude-code",
      });
      const gateway = await createGateway(database);
      const viaGateway = await createSession(database, {
        commandId: "command_effort_gateway",
        connectionId: gateway.connectionId,
        effort: "low",
        executor: "codex-cli",
        model: "openai/gpt-5",
        workspaceId,
      });
      expect(viaGateway.session.executor).toEqual({
        connectionId: gateway.connectionId,
        effort: "low",
        kind: "codex-cli",
        model: "openai/gpt-5",
      });
    });
  });
});

describe("Session model bindings on vendor accounts", () => {
  it("binds the model a named or auto-picked vendor account takes, and projects it on the record and activation", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const codex = await createConnection(database);
      const claude = await claudeConnection(database);
      const named = await createSession(database, {
        commandId: "command_model_named",
        connectionId: codex.connectionId,
        effort: "high",
        model: "vendor/model-1.5",
        workspaceId,
      });
      expect(named.session.executor).toEqual({
        connectionId: codex.connectionId,
        effort: "high",
        kind: "codex-cli",
        model: "vendor/model-1.5",
      });
      const picked = await createSession(database, {
        commandId: "command_model_picked",
        effort: "max",
        executor: "claude-code",
        model: "model-large-1",
        workspaceId,
      });
      expect(picked.session.executor).toEqual({
        connectionId: claude.connectionId,
        effort: "max",
        kind: "claude-code",
        model: "model-large-1",
      });
      const shown = await run(database.showSession(picked.session.id));
      expect(shown.session.executor).toEqual(picked.session.executor);
      await startSession(database, named.session.id, "command_model_start");
      const activations = await run(
        database.listSessionActivations("queued", 8),
      );
      expect(activations[0]?.executor).toEqual(named.session.executor);
    });
  });
});
