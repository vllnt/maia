import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import {
  migrationThirtyFiveSql,
  migrationThirtyFourSql,
  migrationThirtyOneSql,
  sessionExecutorBindingsTableSql,
} from "../../storage/migrations/v030-v039/index.js";
import {
  migrationFortyEightSql,
  migrationFortyFourSql,
  migrationFortySevenSql,
  sessionExecutorBindingModelSql,
} from "../../storage/migrations/v040-v049/index.js";
import {
  migrationFiftyEightSql,
  migrationFiftyFiveSql,
  migrationFiftyFourSql,
  runtimeFailureColumnsSql,
} from "../../storage/migrations/v050-v059/index.js";
import {
  migrationSixtyNineSql,
  migrationSixtyTwoSql,
  runEventJournalMigration,
} from "../../storage/migrations/v060-v069/index.js";
import {
  migrationSeventyEightSql,
  migrationSeventyNineSql,
  migrationSeventySql,
  migrationSeventyThreeSql,
  migrationSeventyTwoSql,
} from "../../storage/migrations/v070-v079/index.js";
import { migrationEightySql } from "../../storage/migrations/v080-v089/index.js";
import { migrationOneHundredOneSql } from "../../storage/migrations/v100-v109/index.js";
import {
  migrationOneHundredTwentyEightSql,
  migrationOneHundredTwentyFourSql,
  migrationOneHundredTwentySevenSql,
  sessionWakeOnChildSettleColumnSql,
} from "../../storage/migrations/v120-v129/index.js";
import { migrationOneHundredThirtySixSql } from "../../storage/migrations/v130-v139/index.js";
import {
  migrationOneHundredFortyFourSql,
  migrationOneHundredFortyNineSql,
  migrationOneHundredFortyOneSql,
  migrationOneHundredFortySevenSql,
  migrationOneHundredFortySixSql,
  migrationOneHundredFortySql,
  migrationOneHundredFortyThreeSql,
} from "../../storage/migrations/v140-v149/index.js";
import {
  migrationOneHundredFiftyThreeSql,
  sessionCurrentBindingViewSql,
  sessionRestartHandoffsTableSql,
  turnAttributionColumnsSql,
} from "../../storage/migrations/v150-v159/index.js";
import { migrationOneHundredSixtyOneSql } from "../../storage/migrations/v160-v169/index.js";
import {
  applyMigrations,
  configureDatabase,
} from "../../storage/schema/index.js";
import { seedTriggersTableSql } from "../database/index.js";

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

/** Removes migration 70's start directory, for fixtures that restore an older shape. */
export const dropSessionStartDirectoryColumnSql =
  "ALTER TABLE sessions DROP COLUMN start_directory;";

/** Adds migration 75's activity checkpoint columns without its backfill, for fixtures that seed an older shape. */
export const addSessionActivityColumnsSql = `ALTER TABLE sessions ADD COLUMN activity TEXT;
ALTER TABLE sessions ADD COLUMN activity_approval_id TEXT;`;

/** Adds migration 81's status checkpoint columns without its backfill, and migration 83's turn signal, for fixtures that seed an older shape. */
export const addSessionStatusColumnsSql = `ALTER TABLE sessions ADD COLUMN status TEXT;
ALTER TABLE sessions ADD COLUMN status_approval_id TEXT;
ALTER TABLE session_turns ADD COLUMN signal TEXT;`;

/** Removes migration 75's activity checkpoint and the approvals table a fixture seeds with it, for fixtures that restore an older shape. */
export const dropSessionActivitySql = `DROP TABLE session_approvals;
ALTER TABLE sessions DROP COLUMN activity;
ALTER TABLE sessions DROP COLUMN activity_approval_id;`;

/** Removes migration 72's receipt revision, 73's state columns and 75's activity checkpoint, for fixtures that restore an older shape. */
export const dropEventRowStateSql = `DROP TABLE turn_interrupts;
ALTER TABLE sessions DROP COLUMN stop_revision;
ALTER TABLE command_receipts DROP COLUMN aggregate_revision;
${dropSessionActivitySql}`;

/** Removes migration 78's host-authority trigger and columns, for fixtures that restore an older shape. */
export const dropHostAuthoritySql = `DROP TRIGGER sessions_host_authority_immutable;
ALTER TABLE sessions DROP COLUMN permission_mode;
ALTER TABLE sessions DROP COLUMN host_authority;`;

/** Removes migration 81's status checkpoint and migration 83's turn signal, for fixtures that restore an older shape. */
export const dropSessionStatusSql = `ALTER TABLE sessions DROP COLUMN status;
ALTER TABLE sessions DROP COLUMN status_approval_id;
ALTER TABLE session_turns DROP COLUMN signal;`;

/** Removes migration 79's Session labels, for fixtures that restore an older shape. */
export const dropSessionLabelsSql =
  "ALTER TABLE sessions DROP COLUMN labels_json;";

/** Removes migration 80's archive time, for fixtures that restore an older shape. */
export const dropSessionArchivedAtSql =
  "ALTER TABLE sessions DROP COLUMN archived_at;";

/** Removes migration 122's parent-wake opt-in, for fixtures that restore an older shape. */
export const dropSessionWakeOptInSql =
  "ALTER TABLE sessions DROP COLUMN wake_on_child_settle;";

/** Removes migration 128's pin time, for fixtures that restore an older shape. */
export const dropSessionPinnedAtSql =
  "ALTER TABLE sessions DROP COLUMN pinned_at;";

/** Gives current Session code its settings columns when seeding a legacy store. */
export const addSessionExecutorSettingsSql =
  migrationOneHundredThirtySixSql + migrationOneHundredFortyThreeSql;

/** Restores the Session settings shape before migrations 136 and 143. */
export const dropSessionExecutorSettingsSql = `
ALTER TABLE sessions DROP COLUMN executor_effort_default;
ALTER TABLE sessions DROP COLUMN executor_model;
ALTER TABLE sessions DROP COLUMN executor_effort;
`;

/** Removes migration 141's usage-limit state and turn retry lineage. */
export const dropSessionUsageLimitSql = `DROP TABLE session_usage_limits;
ALTER TABLE session_turns DROP COLUMN usage_limit_retry_snoozed;
ALTER TABLE session_turns DROP COLUMN usage_limit_retry_count;`;

/** Removes migration 144's turn usage record, for fixtures that restore an older shape. */
export const dropTurnUsageRecordSql = `DROP INDEX session_turns_state_updated;
ALTER TABLE session_turns DROP COLUMN reported_session_cost_usd;
ALTER TABLE session_turns DROP COLUMN reported_cost_usd;
ALTER TABLE session_turns DROP COLUMN model;
ALTER TABLE session_turns DROP COLUMN connection_id;
ALTER TABLE session_turns DROP COLUMN harness;`;

/** Drops what migration 147 adds, for a test that wrote rows with today's turn code before it. */
export const dropTurnResumesSql = `DROP TABLE session_turn_resumes;
ALTER TABLE session_turns DROP COLUMN resume_text;`;

/** Removes migration 146's editable tool selection columns. */
const dropToolSelectionRevisionSql = `
ALTER TABLE sessions DROP COLUMN in_flight_tool_selection_json;
ALTER TABLE sessions DROP COLUMN tool_selection_revision;`;

/** Removes migration 153's Project archive time, for fixtures that restore an older shape. */
export const dropProjectArchivedAtSql =
  "ALTER TABLE projects DROP COLUMN archived_at;";

/** Gives current Session code its v154 current-binding view and turn attribution columns, v159's handoff table and v161's switch fence, on a legacy store. */
export const addSessionBindingSequenceSql = `ALTER TABLE session_executor_bindings ADD COLUMN sequence INTEGER NOT NULL DEFAULT 1;
${sessionCurrentBindingViewSql}
${turnAttributionColumnsSql}
${sessionRestartHandoffsTableSql}
${migrationOneHundredSixtyOneSql}`;

/** Removes migration 154's view, turn attribution columns and sequence column, v159's handoff table and v161's switch fence, before dropping legacy tables. */
export const dropSessionBindingSequenceSql = `ALTER TABLE sessions DROP COLUMN switch_fence;
DROP TABLE session_restart_handoffs;
DROP VIEW session_current_binding;
ALTER TABLE session_turns DROP COLUMN requested_model;
ALTER TABLE session_turns DROP COLUMN activation_command_id;
ALTER TABLE session_turns DROP COLUMN runtime_thread_id;
ALTER TABLE session_executor_bindings DROP COLUMN sequence;`;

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

/** The journal as schema 68 declares it: its table, indexes and triggers, and its column names. */
const legacyJournal = () => {
  const reference = new DatabaseSync(":memory:");
  try {
    configureDatabase(reference);
    applyMigrations(reference, 68, "2026-01-01T00:00:00.000Z");
    const statements = reference
      .prepare(
        `SELECT sql FROM sqlite_master WHERE tbl_name = 'domain_events' AND sql IS NOT NULL
         ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, rowid`,
      )
      .all()
      .map(({ sql }) => String(sql));
    const columns = reference
      .prepare("PRAGMA table_info(domain_events)")
      .all()
      .map(({ name }) => String(name));
    return { columns: columns.join(", "), statements: statements.join(";\n") };
  } finally {
    reference.close();
  }
};

/** Writes the journal in its v69 shape so current writers can append to a v28 fixture. */
export const upgradeLegacyJournal = (path: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new DatabaseSync(path)),
    (database) =>
      Effect.sync(() => {
        database.exec("PRAGMA foreign_keys = ON");
        database.exec("BEGIN IMMEDIATE");
        runEventJournalMigration(database, migrationSixtyNineSql);
        database.exec("COMMIT");
      }),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );

/** Puts the schema-68 journal back, keeping its rows, so the real v69 migration runs on startup. */
export const downgradeLegacyJournal = (path: string) => {
  const { columns, statements } = legacyJournal();
  return executeFixtureSql(
    path,
    `
    PRAGMA foreign_keys = OFF;
    CREATE TEMP TABLE saved_events AS SELECT ${columns} FROM domain_events;
    DROP TABLE domain_events;
    DROP TABLE event_journal_meta;
    ${statements};
    INSERT INTO domain_events(${columns}) SELECT ${columns} FROM saved_events;
    DROP TABLE saved_events;
    PRAGMA foreign_keys = ON;
  `,
  );
};

// Current writers need these relations while seeding a disposable v28 fixture.
const writerRelationsSql =
  migrationThirtyOneSql +
  migrationThirtyFourSql +
  migrationThirtyFiveSql +
  sessionExecutorBindingsTableSql +
  sessionExecutorBindingModelSql +
  migrationSixtyTwoSql +
  migrationSeventySql +
  migrationFortyFourSql +
  migrationFortySevenSql +
  migrationFortyEightSql +
  migrationFiftyFiveSql +
  runtimeFailureColumnsSql +
  migrationFiftyEightSql +
  migrationSeventyTwoSql +
  migrationSeventyThreeSql +
  migrationFiftyFourSql +
  addSessionActivityColumnsSql +
  migrationSeventyEightSql +
  migrationSeventyNineSql +
  migrationEightySql +
  addSessionStatusColumnsSql +
  migrationOneHundredOneSql +
  sessionWakeOnChildSettleColumnSql +
  migrationOneHundredTwentyFourSql +
  migrationOneHundredTwentySevenSql +
  migrationOneHundredTwentyEightSql +
  addSessionExecutorSettingsSql +
  migrationOneHundredFortySql +
  migrationOneHundredFortyOneSql +
  migrationOneHundredFortyFourSql +
  migrationOneHundredFortySixSql +
  migrationOneHundredFortySevenSql +
  migrationOneHundredFortyNineSql +
  seedTriggersTableSql +
  migrationOneHundredFiftyThreeSql +
  addSessionBindingSequenceSql;

export const prepareLegacySessionFixture = (path: string) =>
  upgradeLegacyJournal(path).pipe(
    Effect.andThen(executeFixtureSql(path, writerRelationsSql)),
  );

const dropProjectPagesSql = `DROP TABLE project_page_revisions;
    DROP TABLE project_pages;
    DELETE FROM aggregate_revisions WHERE aggregate_type = 'project_page';`;

const restoreSessionTablesSql = `
    ${dropTurnResumesSql}
    DROP TABLE session_background_marks;
    ${dropToolSelectionRevisionSql}
    ${dropTurnUsageRecordSql}
    ${dropSessionUsageLimitSql}
    DROP TABLE triggers;
    DROP TABLE session_tool_selections;
    DROP TABLE mcp_server_previews;
    DROP TABLE mcp_servers;
    DROP TABLE session_synced_skills; ${dropProjectPagesSql} DROP TABLE session_agent_definitions;
    ${dropSessionBindingSequenceSql}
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
    DROP TABLE session_delegations; DROP TABLE session_lineage; DROP TABLE session_spawns;
    DROP TABLE session_credentials;
    ${dropRuntimeFailureColumnsSql}
    ${dropSessionTitleColumnSql}
    ${dropSessionStartDirectoryColumnSql}
    ${dropEventRowStateSql} ${dropHostAuthoritySql} ${dropSessionLabelsSql} ${dropSessionArchivedAtSql} ${dropSessionStatusSql} ${dropSessionWakeOptInSql} ${dropSessionPinnedAtSql} ${dropSessionExecutorSettingsSql}
    ${dropProjectArchivedAtSql}
  `;

// Restore the historical shape so the real startup migrations remain under test.
export const restoreLegacySessionFixture = (path: string) =>
  downgradeLegacyJournal(path).pipe(
    Effect.andThen(executeFixtureSql(path, restoreSessionTablesSql)),
  );
