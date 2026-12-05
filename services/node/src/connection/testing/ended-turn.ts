import type { DatabaseSync } from "node:sqlite";

const AT = "1970-01-01T00:00:00.000Z";
let seeded = 0;

type EndedTurn = {
  readonly connectionId: string;
  /** When the turn ended (its `updated_at`); the fixture's clock when absent. */
  readonly endedAt?: string;
  /** The turn failed with this code; without one it completed. */
  readonly failureCode?: string;
  readonly model: string;
};

const insertSession = (
  database: DatabaseSync,
  sessionId: string,
  input: EndedTurn,
) => {
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(sessionId, AT, AT);
  database
    .prepare(
      `INSERT INTO session_executor_bindings(session_id, executor, connection_id,
         model, created_at)
       VALUES (?, 'codex-cli', ?, ?, ?)`,
    )
    .run(sessionId, input.connectionId, input.model, AT);
};

const insertTurn = (
  database: DatabaseSync,
  sessionId: string,
  input: EndedTurn,
) => {
  const turnId = `turn_of_${sessionId}`;
  const failed = input.failureCode !== undefined;
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, response_text, failure_reason, failure_code,
         failure_message, revision, session_revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Go.', ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''),
         NULLIF(?, ''), 1, 1, ?, ?)`,
    )
    .run(
      turnId,
      sessionId,
      `command_${turnId}`,
      failed ? "failed" : "completed",
      `runtime_${turnId}`,
      failed ? "" : "Done.",
      failed ? "runtime_failed" : "",
      input.failureCode ?? "",
      failed ? "The turn failed." : "",
      AT,
      input.endedAt ?? AT,
    );
};

/**
 * One Codex Session on the account, bound to `model`, with one ended turn.
 * Foreign keys are off for the inserts, so the fixture needs no Workspace or
 * command receipt.
 */
export const seedEndedTurn = (
  database: DatabaseSync,
  input: EndedTurn,
): void => {
  seeded += 1;
  const sessionId = `session_ended_${String(seeded)}`;
  database.exec("PRAGMA foreign_keys = OFF");
  insertSession(database, sessionId, input);
  insertTurn(database, sessionId, input);
  database.exec("PRAGMA foreign_keys = ON");
};
