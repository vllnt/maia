import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import {
  migrationThirtyFiveSql,
  migrationThirtyOneSql,
  sessionExecutorBindingsTableSql,
} from "../storage/migrations/v030-v039/index.js";
import {
  migrationFortyEightSql,
  migrationFortyFourSql,
  migrationFortySevenSql,
  sessionExecutorBindingModelSql,
} from "../storage/migrations/v040-v049/index.js";
import {
  migrationFiftyEightSql,
  migrationFiftyFiveSql,
  runtimeFailureColumnsSql,
} from "../storage/migrations/v050-v059/index.js";
import { migrationSixtyTwoSql } from "../storage/migrations/v060-v069/index.js";

/** Removes migration 56's failure columns, for fixtures that restore an older shape. */
export const dropRuntimeFailureColumnsSql = [
  "session_runtime_activations",
  "session_turns",
]
  .flatMap((table) =>
    ["failure_code", "failure_message"].map(
      (column) => `ALTER TABLE ${table} DROP COLUMN ${column};`,
    ),
  )
  .join("\n");

/** Removes migration 58's Session title, for fixtures that restore an older shape. */
export const dropSessionTitleColumnSql =
  "ALTER TABLE sessions DROP COLUMN title;";

const executeFixtureSql = (path: string, sql: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new DatabaseSync(path)),
    (database) =>
      Effect.sync(() => {
        database.exec(sql);
      }),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );

// Current writers need these relations while seeding a disposable v28 fixture.
export const prepareLegacySessionFixture = (path: string) =>
  executeFixtureSql(
    path,
    migrationThirtyOneSql +
      migrationThirtyFiveSql +
      sessionExecutorBindingsTableSql +
      sessionExecutorBindingModelSql +
      migrationSixtyTwoSql +
      migrationFortyFourSql +
      migrationFortySevenSql +
      migrationFortyEightSql +
      migrationFiftyFiveSql +
      runtimeFailureColumnsSql +
      migrationFiftyEightSql,
  );

// Restore the historical shape so the real startup migrations remain under test.
export const restoreLegacySessionFixture = (path: string) =>
  executeFixtureSql(
    path,
    `
    DROP TABLE session_agent_definitions;
    DROP TABLE session_executor_bindings;
    DROP TRIGGER projects_container_insert;
    DROP TRIGGER projects_container_update;
    DROP TRIGGER containers_restrict_delete;
    DROP TRIGGER containers_identity_immutable;
    DROP INDEX projects_container_sequence;
    ALTER TABLE projects DROP COLUMN container_id;
    DROP TABLE container_previews;
    DROP TABLE containers;
    DELETE FROM aggregate_revisions WHERE aggregate_type = 'container';
    DROP TABLE hold_previews;
    DROP TABLE hold_targets;
    DROP TABLE holds;
    DROP TABLE session_worktrees;
    DROP INDEX session_messages_sender_created;
    DROP TABLE project_guard_previews;
    DROP TABLE project_session_guards;
    DROP TABLE session_lineage;
    DROP TABLE session_credentials;
    ${dropRuntimeFailureColumnsSql}
    ${dropSessionTitleColumnSql}
  `,
  );
