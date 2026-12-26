import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { makeMigratedTestDatabase } from "../../testing/database/index.js";

import { nativeKey } from "./model.js";
import { readKnowledge, readNativeIdentity, readTurnKeys } from "./reads.js";

const now = "2026-12-04T10:00:00.000Z";
const sqlNull = Option.getOrNull(Option.none());

const turnsOf = (
  turns: readonly {
    readonly id: string;
    readonly nativeTurnId?: string;
    readonly sessionId: string;
    readonly state?: "dispatching";
  }[],
) => {
  const database = makeMigratedTestDatabase(now);
  database.exec("PRAGMA foreign_keys = OFF");
  const insert = database.prepare(
    `INSERT INTO session_turns(turn_id, session_id, sequence, command_id,
      state, input_text, native_turn_id, revision, session_revision,
      created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'ask', ?, 1, 1, ?, ?)`,
  );
  turns.forEach(({ id, nativeTurnId, sessionId, state }, index) => {
    insert.run(
      id,
      sessionId,
      index + 1,
      `command_${id}`,
      state ?? "queued",
      nativeTurnId ?? sqlNull,
      now,
      now,
    );
  });
  return database;
};

describe("a Session's turn keys", () => {
  it("lists each turn of the Session in order, with the executor's own ID when it named one", () => {
    const database = turnsOf([
      { id: "turn_1", nativeTurnId: "codex-a", sessionId: "session_1" },
      { id: "turn_other", sessionId: "session_2" },
      { id: "turn_2", sessionId: "session_1" },
    ]);

    expect(readTurnKeys(database, "session_1")).toEqual([
      { nativeTurnId: "codex-a", turnId: "turn_1" },
      { turnId: "turn_2" },
    ]);
    expect(readTurnKeys(database, "session_none")).toEqual([]);
  });

  it("reports a dispatched turn that waits on the executor's own ID, and not one that has it", () => {
    const database = turnsOf([
      { id: "turn_1", nativeTurnId: "codex-a", sessionId: "session_1" },
      { id: "turn_2", sessionId: "session_1", state: "dispatching" },
      // A cut turn dispatched again keeps the key it ran under.
      {
        id: "turn_cut",
        nativeTurnId: "codex-c",
        sessionId: "session_2",
        state: "dispatching",
      },
    ]);

    expect(readTurnKeys(database, "session_1")).toEqual([
      { nativeTurnId: "codex-a", turnId: "turn_1" },
      { dispatching: true, turnId: "turn_2" },
    ]);
    expect(readTurnKeys(database, "session_2")).toEqual([
      { nativeTurnId: "codex-c", turnId: "turn_cut" },
    ]);
  });
});

describe("current-binding discovery reads", () => {
  it("uses the latest binding sequence for owned keys and native identity, and hides Pi Sessions", () => {
    const database = makeMigratedTestDatabase(now);
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO connections(connection_id, name, executor, config_root_kind,
           config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
         VALUES
           ('conn_codex', 'codex', 'codex-cli', 'system-default', NULL, 'enabled', 2, 1, ?, ?),
           ('conn_claude', 'claude', 'claude-code', 'maia-managed', '/private/claude', 'enabled', 2, 1, ?, ?)`,
      )
      .run(now, now, now, now);
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor, connection_id, created_at)
         VALUES
           ('session_1', 1, 'codex-cli', 'conn_codex', ?),
           ('session_1', 2, 'claude-code', 'conn_claude', ?)`,
      )
      .run(now, now);
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES ('session_1', 'workspace_01', 1, 'codex', 'codex', 'running', 1, ?, ?)`,
      )
      .run(now, now);
    database
      .prepare(
        `INSERT INTO session_runtime_activations(session_id, command_id, runtime, profile,
           status, working_directory, runtime_thread_id, runtime_session_id,
           executable_version, created_at, updated_at)
         VALUES ('session_1', 'cmd_1', 'codex', 'codex', 'ready', '/workspace/project',
           'native_2', 'rt_2', '0.147.0', ?, ?)`,
      )
      .run(now, now);

    expect(readKnowledge(database).maiaNativeKeys).toEqual(
      new Set([nativeKey("claude-code", "native_2")]),
    );
    expect(readNativeIdentity(database, "session_1")).toEqual({
      account: { kind: "maia-managed", path: "/private/claude" },
      executor: "claude-code",
      nativeId: "native_2",
    });

    database.exec(
      "DELETE FROM session_runtime_activations WHERE session_id = 'session_1'",
    );
    database.exec(
      "UPDATE sessions SET runtime = 'pi', profile = 'pi-rpc' WHERE session_id = 'session_1'",
    );
    expect(readKnowledge(database).maiaNativeKeys).toEqual(new Set());
    expect(readNativeIdentity(database, "session_1")).toBeUndefined();
    database.close();
  });
});
