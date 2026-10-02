import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  MAX_T3_IMPORT_KEYBINDINGS,
  MAX_T3_IMPORT_SCRIPTS,
  T3_SUPPORTED_SCHEMA_VERSION,
} from "@maiaos/protocol";
import { Effect, type FileSystem, Option, Schema } from "effect";

/**
 * Tool3's local state, a dedupe and metadata hint and never a transcript:
 * Maia opens the database read-protected (`readOnly`, `query_only`) and
 * selects the allow-listed columns below, never auth tables, `secrets/` or
 * message tables.
 */
export type T3Thread = {
  readonly archived: boolean;
  readonly cwd: string;
  readonly executor?: "claude-code" | "codex-cli";
  readonly nativeId?: string;
  readonly pinned: boolean;
  readonly projectId: string;
  /** T3 reports a provider runtime running for this thread now. */
  readonly running: boolean;
  readonly updatedAt: number;
};

export type T3Script = {
  readonly command: string;
  readonly name: string;
  readonly runOnWorktreeCreate: boolean;
};

export type T3Project = {
  readonly id: string;
  readonly rootPath: string;
  readonly scripts: readonly T3Script[];
  readonly scriptsTruncated: boolean;
  readonly title: string;
};

export type T3Snapshot = {
  readonly projects: readonly T3Project[];
  readonly threads: readonly T3Thread[];
};

export type T3Failure = {
  readonly code: "schema_unsupported" | "source_unavailable";
  readonly message: string;
};

const MAXIMUM_PROJECTS = 256;
const MAXIMUM_THREADS = 5000;
const MAXIMUM_KEYBINDINGS_BYTES = 256 * 1024;

/** Every column Maia reads; a missing one means T3 changed and Maia stops. */
const ALLOWED_COLUMNS = [
  [
    "projection_projects",
    ["deleted_at", "project_id", "scripts_json", "title", "workspace_root"],
  ],
  [
    "projection_threads",
    [
      "archived_at",
      "deleted_at",
      "pinned_at",
      "project_id",
      "thread_id",
      "updated_at",
      "worktree_path",
    ],
  ],
  [
    "provider_session_runtime",
    ["provider_name", "resume_cursor_json", "status", "thread_id"],
  ],
] as const;

const failure = (code: T3Failure["code"], message: string): T3Failure => ({
  code,
  message,
});

const versionSchema = Schema.Struct({ version: Schema.NullOr(Schema.Number) });
const columnSchema = Schema.Struct({ name: Schema.String });
const projectRowSchema = Schema.Struct({
  projectId: Schema.String,
  rootPath: Schema.String,
  scriptsJson: Schema.NullOr(Schema.String),
  title: Schema.String,
});
const threadRowSchema = Schema.Struct({
  archived: Schema.Number,
  claudeResume: Schema.NullOr(Schema.String),
  claudeSessionId: Schema.NullOr(Schema.String),
  codexThreadId: Schema.NullOr(Schema.String),
  cwd: Schema.NullOr(Schema.String),
  pinned: Schema.Number,
  projectId: Schema.String,
  provider: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
const scriptsSchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      command: Schema.String,
      name: Schema.String,
      runOnWorktreeCreate: Schema.optional(Schema.Boolean),
    }),
  ),
);
const decodeOptions = { onExcessProperty: "ignore" } as const;
const decodeScripts = Schema.decodeUnknownOption(scriptsSchema, decodeOptions);

const requireSchema = (database: DatabaseSync): T3Failure | undefined => {
  const { version } = Schema.decodeUnknownSync(versionSchema)(
    database
      .prepare("SELECT max(migration_id) AS version FROM effect_sql_migrations")
      .get(),
  );
  if (version !== T3_SUPPORTED_SCHEMA_VERSION)
    return failure(
      "schema_unsupported",
      `T3 state schema ${String(version)} is not the supported ${String(T3_SUPPORTED_SCHEMA_VERSION)}; Maia reads nothing from it.`,
    );
  const missing = ALLOWED_COLUMNS.some(([table, columns]) => {
    const present = new Set(
      database
        .prepare("SELECT name FROM pragma_table_info(?)")
        .all(table)
        .map((row) => Schema.decodeUnknownSync(columnSchema)(row).name),
    );
    return columns.some((column) => !present.has(column));
  });
  return missing
    ? failure("schema_unsupported", "T3 state is missing a column Maia reads.")
    : undefined;
};

const boundedText = (value: string, maximum: number) => value.slice(0, maximum);

const scriptsOf = (json: null | string) => {
  const decoded = json === null ? Option.none() : decodeScripts(json);
  const scripts = Option.isNone(decoded) ? [] : decoded.value;
  return {
    scripts: scripts.slice(0, MAX_T3_IMPORT_SCRIPTS).map((script) => ({
      command: boundedText(script.command, 2048),
      name: boundedText(script.name, 128),
      runOnWorktreeCreate: script.runOnWorktreeCreate === true,
    })),
    scriptsTruncated: scripts.length > MAX_T3_IMPORT_SCRIPTS,
  };
};

const readProjects = (database: DatabaseSync): readonly T3Project[] =>
  database
    .prepare(
      `SELECT project_id AS projectId, title, workspace_root AS rootPath,
         scripts_json AS scriptsJson
       FROM projection_projects WHERE deleted_at IS NULL
       ORDER BY project_id LIMIT ?`,
    )
    .all(MAXIMUM_PROJECTS)
    .map((row) => Schema.decodeUnknownSync(projectRowSchema)(row))
    .map((row) => ({
      id: row.projectId,
      rootPath: row.rootPath,
      title: row.title,
      ...scriptsOf(row.scriptsJson),
    }));

const nativeIdentity = (row: typeof threadRowSchema.Type) => {
  if (row.provider === "claudeAgent") {
    const id = row.claudeResume ?? row.claudeSessionId;
    return id === null
      ? {}
      : { executor: "claude-code" as const, nativeId: id };
  }
  return row.provider === "codex" && row.codexThreadId !== null
    ? { executor: "codex-cli" as const, nativeId: row.codexThreadId }
    : {};
};

/** Native IDs come out of the resume cursor by JSON path; the rest stays in SQLite. */
const threadSelect = `SELECT thread.project_id AS projectId,
    thread.worktree_path AS cwd, thread.updated_at AS updatedAt,
    (thread.archived_at IS NOT NULL) AS archived,
    (thread.pinned_at IS NOT NULL) AS pinned,
    runtime.provider_name AS provider, runtime.status AS status,
    json_extract(runtime.resume_cursor_json, '$.resume') AS claudeResume,
    json_extract(runtime.resume_cursor_json, '$.sessionId') AS claudeSessionId,
    json_extract(runtime.resume_cursor_json, '$.threadId') AS codexThreadId
  FROM projection_threads AS thread
  LEFT JOIN provider_session_runtime AS runtime
    ON runtime.thread_id = thread.thread_id
  WHERE thread.deleted_at IS NULL
  ORDER BY thread.updated_at DESC LIMIT ?`;

const toThread = (
  row: typeof threadRowSchema.Type,
  roots: ReadonlyMap<string, string>,
): readonly T3Thread[] => {
  const cwd = row.cwd ?? roots.get(row.projectId);
  if (cwd === undefined) return [];
  const updatedAt = Date.parse(row.updatedAt);
  return [
    {
      archived: row.archived === 1,
      cwd,
      ...nativeIdentity(row),
      pinned: row.pinned === 1,
      projectId: row.projectId,
      running: row.status === "running",
      updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
    },
  ];
};

const readThreads = (
  database: DatabaseSync,
  projects: readonly T3Project[],
): readonly T3Thread[] => {
  const roots = new Map(
    projects.map((project) => [project.id, project.rootPath]),
  );
  return database
    .prepare(threadSelect)
    .all(MAXIMUM_THREADS)
    .map((row) => Schema.decodeUnknownSync(threadRowSchema)(row))
    .flatMap((row) => toThread(row, roots));
};

const openReadOnly = (path: string) =>
  Effect.acquireRelease(
    Effect.try({
      catch: () =>
        failure(
          "source_unavailable",
          "T3 state could not be opened read-only.",
        ),
      try: () => {
        const database = new DatabaseSync(path, { readOnly: true });
        database.exec("PRAGMA query_only = ON");
        return database;
      },
    }),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );

/** The T3 state database under `<t3 home>/userdata`, pinned to one schema. */
export const readT3Snapshot = (
  t3Home: string,
): Effect.Effect<T3Snapshot, T3Failure> =>
  Effect.scoped(
    Effect.gen(function* () {
      const database = yield* openReadOnly(
        join(t3Home, "userdata", "state.sqlite"),
      );
      return yield* Effect.try({
        catch: () =>
          failure("schema_unsupported", "T3 state did not match its schema."),
        try: () => {
          const schemaFailure = requireSchema(database);
          if (schemaFailure !== undefined) return schemaFailure;
          const projects = readProjects(database);
          return { projects, threads: readThreads(database, projects) };
        },
      }).pipe(
        Effect.flatMap((value) =>
          "code" in value ? Effect.fail(value) : Effect.succeed(value),
        ),
      );
    }),
  );

const keybindingsSchema = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ command: Schema.String, key: Schema.String })),
);

/** T3 keybindings as untrusted text for a client setting proposal. */
export const readT3Keybindings = (
  fileSystem: FileSystem.FileSystem,
  t3Home: string,
) =>
  Effect.gen(function* () {
    const path = join(t3Home, "userdata", "keybindings.json");
    const info = yield* fileSystem.stat(path);
    if (info.type !== "File" || Number(info.size) > MAXIMUM_KEYBINDINGS_BYTES)
      return { entries: [], present: false, total: 0 };
    const text = yield* fileSystem.readFileString(path);
    const decoded = Schema.decodeUnknownOption(
      keybindingsSchema,
      decodeOptions,
    )(text);
    if (Option.isNone(decoded)) return { entries: [], present: true, total: 0 };
    return {
      entries: decoded.value
        .slice(0, MAX_T3_IMPORT_KEYBINDINGS)
        .map((rule) => ({
          command: boundedText(rule.command, 128),
          key: boundedText(rule.key, 64),
        })),
      present: true,
      total: decoded.value.length,
    };
  }).pipe(
    Effect.orElseSucceed(() => ({ entries: [], present: false, total: 0 })),
  );
