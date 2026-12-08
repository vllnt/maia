import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { makeMigratedTestDatabase } from "../../testing/database.js";

import { readTurnKeys } from "./reads.js";

const now = "2026-12-04T10:00:00.000Z";
const sqlNull = Option.getOrNull(Option.none());

const turnsOf = (
  turns: readonly {
    readonly id: string;
    readonly nativeTurnId?: string;
    readonly sessionId: string;
  }[],
) => {
  const database = makeMigratedTestDatabase(now);
  database.exec("PRAGMA foreign_keys = OFF");
  const insert = database.prepare(
    `INSERT INTO session_turns(turn_id, session_id, sequence, command_id,
      state, input_text, native_turn_id, revision, session_revision,
      created_at, updated_at)
      VALUES (?, ?, ?, ?, 'queued', 'ask', ?, 1, 1, ?, ?)`,
  );
  turns.forEach(({ id, nativeTurnId, sessionId }, index) => {
    insert.run(
      id,
      sessionId,
      index + 1,
      `command_${id}`,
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
});
