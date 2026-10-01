import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import { migrationFortyFourSql } from "./migration-forty-four.js";
import { migrationThirtyFiveSql } from "./migration-thirty-five.js";
import { sessionExecutorBindingsTableSql } from "./migration-thirty-nine.js";
import { migrationThirtyOneSql } from "./migration-thirty-one.js";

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
      migrationFortyFourSql,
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
  `,
  );
