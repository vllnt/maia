import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Native session stores built in temporary directories: Claude Code
 * transcripts and pid records, a T3 state database and a scripted
 * `codex app-server`. Tests never read the owner's real stores.
 */
/**
 * Git's on-disk layout for a repository with one linked worktree, written
 * directly so no Git process runs: `.git/HEAD`, and the worktree's `.git`
 * file pointing at `.git/worktrees/<name>` with its `commondir`.
 */
export const writeGitLayout = async (input: {
  readonly repository: string;
  readonly worktree: string;
}): Promise<void> => {
  const gitDirectory = join(input.repository, ".git");
  const linked = join(gitDirectory, "worktrees", "feature");
  await mkdir(join(input.repository, "src"), { recursive: true });
  await mkdir(linked, { recursive: true });
  await mkdir(input.worktree, { recursive: true });
  await writeFile(join(gitDirectory, "HEAD"), "ref: refs/heads/main\n");
  await writeFile(join(linked, "HEAD"), "ref: refs/heads/feature\n");
  await writeFile(join(linked, "commondir"), "../..\n");
  await writeFile(join(linked, "gitdir"), `${join(input.worktree, ".git")}\n`);
  await writeFile(join(input.worktree, ".git"), `gitdir: ${linked}\n`);
};

export type ClaudeFixtureSession = {
  readonly cwd: string;
  readonly entrypoint?: string;
  readonly modifiedAt: Date;
  readonly prompt: string;
  readonly reply?: string;
  readonly sessionId: string;
};

const encodeProjectDirectory = (cwd: string): string =>
  cwd.replaceAll(/[^A-Za-z0-9]/gu, "-");

/** Two transcript lines: the prompt, then a reply with one tool call. */
const claudeLines = (session: ClaudeFixtureSession): string => {
  const base = `"cwd":${JSON.stringify(session.cwd)},"entrypoint":${JSON.stringify(session.entrypoint ?? "cli")},"gitBranch":"main","sessionId":"${session.sessionId}"`;
  const reply = JSON.stringify([
    { text: session.reply ?? "Looking.", type: "text" },
    {
      id: "tool_1",
      input: { command: "ls -la" },
      name: "Bash",
      type: "tool_use",
    },
  ]);
  return [
    `{${base},"message":{"content":${JSON.stringify(session.prompt)},"role":"user"},"parentUuid":null,"timestamp":"2026-10-01T10:00:00.000Z","type":"user","uuid":"u1"}`,
    `{${base},"message":{"content":${reply},"role":"assistant"},"parentUuid":"u1","timestamp":"2026-10-01T10:00:05.000Z","type":"assistant","uuid":"a1"}`,
    "",
  ].join("\n");
};

export const writeClaudeSession = async (
  configRoot: string,
  session: ClaudeFixtureSession,
): Promise<string> => {
  const directory = join(
    configRoot,
    "projects",
    encodeProjectDirectory(session.cwd),
  );
  await mkdir(directory, { recursive: true });
  const path = join(directory, `${session.sessionId}.jsonl`);
  await writeFile(path, claudeLines(session));
  await utimes(path, session.modifiedAt, session.modifiedAt);
  return path;
};

export const writeClaudePidRecord = async (
  configRoot: string,
  pid: number,
  sessionId: string,
): Promise<void> => {
  await mkdir(join(configRoot, "sessions"), { recursive: true });
  await writeFile(
    join(configRoot, "sessions", `${String(pid)}.json`),
    JSON.stringify({ cwd: "/", pid, sessionId, startedAt: 1 }),
  );
};

export type T3FixtureProject = {
  readonly id: string;
  readonly rootPath: string;
  readonly scriptsJson?: string;
  readonly title: string;
};

export type T3FixtureThread = {
  readonly archived?: boolean;
  readonly cursor?: string;
  readonly id: string;
  readonly pinned?: boolean;
  readonly projectId: string;
  readonly provider?: "claudeAgent" | "codex";
  readonly status?: string;
  readonly updatedAt: string;
};

/** The subset of T3's schema 54 that Maia reads, plus tables it must not. */
const T3_SCHEMA = `
CREATE TABLE effect_sql_migrations (
  migration_id INTEGER PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  name TEXT NOT NULL
);
CREATE TABLE projection_projects (
  project_id TEXT PRIMARY KEY, title TEXT NOT NULL,
  workspace_root TEXT NOT NULL, scripts_json TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  default_model_selection_json TEXT
);
CREATE TABLE projection_threads (
  thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
  branch TEXT, worktree_path TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, deleted_at TEXT, archived_at TEXT, pinned_at TEXT
);
CREATE TABLE provider_session_runtime (
  thread_id TEXT PRIMARY KEY, provider_name TEXT NOT NULL,
  adapter_key TEXT NOT NULL, status TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  resume_cursor_json TEXT, runtime_payload_json TEXT
);
CREATE TABLE projection_thread_messages (thread_id TEXT, text TEXT);
CREATE TABLE auth_sessions (session_id TEXT, token TEXT);
`;

const insertProject = (database: DatabaseSync, project: T3FixtureProject) => {
  database
    .prepare(
      `INSERT INTO projection_projects(project_id, title, workspace_root,
         scripts_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      project.id,
      project.title,
      project.rootPath,
      project.scriptsJson ?? "[]",
      "2026-10-01T00:00:00.000Z",
      "2026-10-01T00:00:00.000Z",
    );
};

const insertRuntime = (database: DatabaseSync, thread: T3FixtureThread) => {
  if (thread.provider === undefined) return;
  database
    .prepare(
      `INSERT INTO provider_session_runtime(thread_id, provider_name,
         adapter_key, status, last_seen_at, resume_cursor_json)
       VALUES (?, ?, 'adapter', ?, ?, nullif(?, ''))`,
    )
    .run(
      thread.id,
      thread.provider,
      thread.status ?? "stopped",
      thread.updatedAt,
      thread.cursor ?? "",
    );
};

const insertThread = (database: DatabaseSync, thread: T3FixtureThread) => {
  database
    .prepare(
      `INSERT INTO projection_threads(thread_id, project_id, title,
         created_at, updated_at, archived_at, pinned_at)
       VALUES (?, ?, 'Secret title', ?, ?, nullif(?, ''), nullif(?, ''))`,
    )
    .run(
      thread.id,
      thread.projectId,
      thread.updatedAt,
      thread.updatedAt,
      thread.archived === true ? thread.updatedAt : "",
      thread.pinned === true ? thread.updatedAt : "",
    );
  database
    .prepare("INSERT INTO projection_thread_messages VALUES (?, ?)")
    .run(thread.id, "Secret message");
  insertRuntime(database, thread);
};

export const writeT3Database = async (
  t3Home: string,
  input: {
    readonly projects: readonly T3FixtureProject[];
    readonly schemaVersion?: number;
    readonly threads: readonly T3FixtureThread[];
  },
): Promise<void> => {
  await mkdir(join(t3Home, "userdata"), { recursive: true });
  const database = new DatabaseSync(join(t3Home, "userdata", "state.sqlite"));
  try {
    database.exec(T3_SCHEMA);
    database
      .prepare("INSERT INTO effect_sql_migrations VALUES (?, ?, ?)")
      .run(input.schemaVersion ?? 54, "2026-10-01", "Latest");
    database
      .prepare("INSERT INTO auth_sessions VALUES ('s', 'secret-token')")
      .run();
    input.projects.forEach((project) => {
      insertProject(database, project);
    });
    input.threads.forEach((thread) => {
      insertThread(database, thread);
    });
  } finally {
    database.close();
  }
};

/**
 * A scripted `codex app-server`: answers `initialize`, `thread/list`,
 * `thread/read` and `thread/turns/list` (one item per turn page) from a JSON
 * file of threads and items, and logs each request.
 */
export const CODEX_DRIVER_SOURCE = `
import { appendFileSync, readFileSync } from "node:fs";
const [log, data] = process.argv.slice(2);
const { threads, items } = JSON.parse(readFileSync(data, "utf8"));
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const message = JSON.parse(line);
    appendFileSync(log, line + "\\n");
    if (message.method === "initialize") {
      send({ id: message.id, result: { userAgent: "maia_node/0.160.0 (test)" } });
    } else if (message.method === "thread/list") {
      const offset = Number(message.params.cursor ?? "0");
      const page = threads.slice(offset, offset + message.params.limit);
      const next = offset + page.length < threads.length ? String(offset + page.length) : null;
      send({ id: message.id, result: { data: page, nextCursor: next } });
    } else if (message.method === "thread/turns/list") {
      const all = items[message.params.threadId] ?? [];
      const offset = Number(message.params.cursor ?? "0");
      const turns = all.slice(offset, offset + 1).map((item, index) => ({ id: "turn_" + (offset + index), items: [item] }));
      const next = offset + 1 < all.length ? String(offset + 1) : null;
      send({ id: message.id, result: { data: turns, nextCursor: next } });
    } else if (message.method === "thread/read") {
      const thread = threads.find((value) => value.id === message.params.threadId);
      if (thread === undefined) {
        send({ id: message.id, error: { code: -32600, message: "thread not found" } });
      } else {
        const turns = message.params.includeTurns ? [{ id: "turn_1", items: items[thread.id] ?? [] }] : [];
        send({ id: message.id, result: { thread: { ...thread, turns } } });
      }
    }
  }
});
`;

const codexThreadDefaults = {
  cliVersion: "0.160.0",
  ephemeral: false,
  gitInfo: { branch: "main" },
  model: "gpt-5.5",
  modelProvider: "openai",
  name: "Secret name",
  preview: "Secret preview",
  projectId: "p",
  source: "cli",
  turns: [],
} as const;

/** One Codex thread as `thread/list` answers it. */
export const codexThread = (input: {
  readonly cwd: string;
  readonly historyMode?: "legacy" | "paginated";
  readonly id: string;
  readonly originator?: string;
  readonly parentThreadId?: string;
  readonly status?: string;
  readonly threadSource?: string;
  readonly updatedAt: number;
}) => ({
  ...codexThreadDefaults,
  createdAt: input.updatedAt - 60,
  cwd: input.cwd,
  ...(input.historyMode === undefined
    ? {}
    : { historyMode: input.historyMode }),
  id: input.id,
  originator: input.originator ?? "codex_cli_rs",
  ...(input.parentThreadId === undefined
    ? {}
    : { parentThreadId: input.parentThreadId }),
  sessionId: input.id,
  status: { type: input.status ?? "notLoaded" },
  ...(input.threadSource === undefined
    ? {}
    : { threadSource: input.threadSource }),
  updatedAt: input.updatedAt,
});
