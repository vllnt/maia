import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { seedTestConnection } from "../../testing/access/index.js";
import { makeMigratedTestDatabase } from "../../testing/database/index.js";
import { seedEndedTurn } from "../testing/ended-turn.js";

import { readRefusedModels } from "./refused-models.js";

let database: DatabaseSync;
let account = "";

beforeEach(() => {
  database = makeMigratedTestDatabase("1970-01-01T00:00:00.000Z");
  account = seedTestConnection(database, "codex-a");
});

afterEach(() => {
  database.close();
});

describe("readRefusedModels", () => {
  it("names each model whose latest ended turn on the account the provider refused", () => {
    seedEndedTurn(database, {
      connectionId: account,
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    seedEndedTurn(database, {
      connectionId: account,
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    seedEndedTurn(database, {
      connectionId: account,
      failureCode: "rate_limited",
      model: "grok-4.5",
    });
    seedEndedTurn(database, { connectionId: account, model: "gpt-6-sol" });
    expect(readRefusedModels(database, account)).toEqual(["gpt-5.5"]);
  });

  it("brings a model back once a later turn on it completes", () => {
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:01:00.000Z",
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:02:00.000Z",
      model: "gpt-5.5",
    });
    expect(readRefusedModels(database, account)).toEqual([]);
  });

  it("keeps a model hidden when a later turn on it fails for another reason", () => {
    seedEndedTurn(database, {
      connectionId: account,
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    ["connection_failed", "authentication_failed", "runtime_failed"].forEach(
      (failureCode) => {
        seedEndedTurn(database, {
          connectionId: account,
          failureCode,
          model: "gpt-5.5",
        });
      },
    );
    expect(readRefusedModels(database, account)).toEqual(["gpt-5.5"]);
  });

  it("decides by when a turn ended, not when it was queued", () => {
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:02:00.000Z",
      model: "gpt-5.5",
    });
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:01:00.000Z",
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:01:00.000Z",
      model: "gpt-6-sol",
    });
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:02:00.000Z",
      failureCode: "model_rejected",
      model: "gpt-6-sol",
    });
    expect(readRefusedModels(database, account)).toEqual(["gpt-6-sol"]);
  });

  it("keeps a refusal over a turn that completed in the same instant", () => {
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:01:00.000Z",
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    // A message merged into a running turn completes, with no response, as
    // it merges; the turn it joined can fail in that same millisecond.
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:01:00.000Z",
      model: "gpt-5.5",
    });
    expect(readRefusedModels(database, account)).toEqual(["gpt-5.5"]);
  });

  it("reads only this account's Sessions", () => {
    const other = seedTestConnection(database, "codex-b");
    seedEndedTurn(database, {
      connectionId: other,
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    expect(readRefusedModels(database, account)).toEqual([]);
    expect(readRefusedModels(database, other)).toEqual(["gpt-5.5"]);
  });

  it("attributes refusals to each turn's claimed account and model across binding switches and Pi", () => {
    const other = seedTestConnection(database, "codex-b");
    const at = "1970-01-01T00:01:00.000Z";
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, created_at)
         VALUES ('session_switched', 1, 'codex-cli', ?, 'gpt-5.5', ?)`,
      )
      .run(account, at);
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES ('session_switched', 'workspace_01', 1, 'codex', 'codex', 'running', 1, ?, ?)`,
      )
      .run(at, at);
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, created_at)
         VALUES ('session_switched', 2, 'codex-cli', ?, 'gpt-6-sol', ?)`,
      )
      .run(other, "1970-01-01T00:02:00.000Z");
    // Turn 1 ran on account / gpt-5.5 and failed with model_rejected.
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, runtime_thread_id, harness, connection_id, model,
           failure_reason, failure_code, failure_message, revision, session_revision,
           created_at, updated_at)
         VALUES ('turn_refused_a', 'session_switched', 'cmd_1', 'failed', 'Go.',
           'rt_1', 'thread_a', 'codex-cli', ?, 'gpt-5.5', 'runtime_failed',
           'model_rejected', 'Unknown model.', 1, 1, ?, ?)`,
      )
      .run(account, at, at);
    // Turn 2 ran on other / gpt-6-sol and completed.
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, runtime_thread_id, harness, connection_id, model,
           response_text, revision, session_revision, created_at, updated_at)
         VALUES ('turn_ok_b', 'session_switched', 'cmd_2', 'completed', 'Go.',
           'rt_2', 'thread_b', 'codex-cli', ?, 'gpt-6-sol', 'Done.', 1, 1,
           '1970-01-01T00:02:00.000Z', '1970-01-01T00:02:00.000Z')`,
      )
      .run(other);
    // Turn 3 ran after switching to Pi (connection_id IS NULL, runtime_thread_id IS NOT NULL) and completed.
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, runtime_thread_id, response_text, revision,
           session_revision, created_at, updated_at)
         VALUES ('turn_ok_pi', 'session_switched', 'cmd_3', 'completed', 'Go.',
           'rt_3', 'thread_pi', 'Done.', 1, 1,
           '1970-01-01T00:03:00.000Z', '1970-01-01T00:03:00.000Z')`,
      )
      .run();
    database.exec("PRAGMA foreign_keys = ON");

    expect(readRefusedModels(database, account)).toEqual(["gpt-5.5"]);
    expect(readRefusedModels(database, other)).toEqual([]);
  });

  it("clears a refused alias via requested_model when completion reports a canonical model ID, and blocks legacy fallback on switched Sessions", () => {
    const other = seedTestConnection(database, "codex-b");
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, created_at)
         VALUES
           ('session_alias', 1, 'codex-cli', ?, 'gpt-alias', '1970-01-01T00:01:00.000Z'),
           ('session_alias', 2, 'codex-cli', ?, 'gpt-other', '1970-01-01T00:02:00.000Z')`,
      )
      .run(account, other);
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, runtime_thread_id, activation_command_id, harness,
           connection_id, model, requested_model, failure_reason, failure_code,
           failure_message, revision, session_revision, created_at, updated_at)
         VALUES ('turn_alias_fail', 'session_alias', 'cmd_a1', 'failed', 'Go.',
           'rt_a1', 'thread_1', 'act_1', 'codex-cli', ?, 'gpt-alias', 'gpt-alias',
           'runtime_failed', 'model_rejected', 'No alias', 1, 1,
           '1970-01-01T00:01:00.000Z', '1970-01-01T00:01:00.000Z')`,
      )
      .run(account);
    // A NULL-attribution row on a switched Session must never fall back to sequence 1 and clear gpt-alias.
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, response_text, revision, session_revision, created_at, updated_at)
         VALUES ('turn_null_switched', 'session_alias', 'cmd_a2', 'completed', 'Steer.',
           'rt_a2', '', 1, 1, '1970-01-01T00:02:00.000Z', '1970-01-01T00:02:00.000Z')`,
      )
      .run();
    expect(readRefusedModels(database, account)).toEqual(["gpt-alias"]);

    // A later completion requesting gpt-alias whose provider reports canonical gpt-5.5-2026 clears gpt-alias.
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, runtime_thread_id, activation_command_id, harness,
           connection_id, model, requested_model, response_text, revision,
           session_revision, created_at, updated_at)
         VALUES ('turn_alias_ok', 'session_alias', 'cmd_a3', 'completed', 'Retry.',
           'rt_a3', 'thread_3', 'act_3', 'codex-cli', ?, 'gpt-5.5-2026', 'gpt-alias',
           'Done.', 1, 1, '1970-01-01T00:03:00.000Z', '1970-01-01T00:03:00.000Z')`,
      )
      .run(account);
    database.exec("PRAGMA foreign_keys = ON");

    expect(readRefusedModels(database, account)).toEqual([]);
  });
});
