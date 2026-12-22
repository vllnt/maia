import { mkdir, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ListingWindow, Position } from "../sources/listing/index.js";

/**
 * A process the fixture host runs: `<root>/<pid>/cmdline` holds its
 * NUL-separated arguments.
 */
export const writeProcess = async (
  processRoot: string,
  pid: number,
  argv: readonly string[],
): Promise<void> => {
  await mkdir(join(processRoot, String(pid), "fd"), { recursive: true });
  await writeFile(
    join(processRoot, String(pid), "cmdline"),
    `${argv.join("\0")}\0`,
  );
};

/** A file a fixture process holds open: `<root>/<pid>/fd/<name>` links to `target`. */
export const writeOpenFile = async (
  processRoot: string,
  pid: number,
  target: string,
): Promise<void> => {
  const directory = join(processRoot, String(pid), "fd");
  await mkdir(directory, { recursive: true });
  await symlink(
    target,
    join(directory, Buffer.from(target).toString("hex").slice(-40)),
  );
};

/**
 * Native session stores built in temporary directories: Claude Code
 * transcripts and pid records and a scripted `codex app-server`. Tests never
 * read the owner's real stores.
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

/**
 * A scripted `codex app-server`: answers `initialize`, `thread/list`,
 * `thread/read` and `thread/turns/list` (one item per turn page) from a JSON
 * file of threads and items, and logs each request. Under a `CODEX_HOME`, as
 * Codex does, it reads that account's own `threads.json` instead.
 */
export const CODEX_DRIVER_SOURCE = `
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const [log, defaultData] = process.argv.slice(2);
const home = process.env.CODEX_HOME;
const data = home === undefined ? defaultData : join(home, "threads.json");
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
      const kinds = message.params.sourceKinds;
      const listed = kinds === undefined ? threads : threads.filter((value) => typeof value.source !== "string" || kinds.includes(value.source));
      const offset = Number(message.params.cursor ?? "0");
      const page = listed.slice(offset, offset + message.params.limit);
      const next = offset + page.length < listed.length ? String(offset + page.length) : null;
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
  readonly source?: string;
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
  ...(input.source === undefined ? {} : { source: input.source }),
  status: { type: input.status ?? "notLoaded" },
  ...(input.threadSource === undefined
    ? {}
    : { threadSource: input.threadSource }),
  updatedAt: input.updatedAt,
});

/** `count` user threads in `/work/app`, one second apart down from `now`. */
export const codexRecentThreads = (now: number, count: number) =>
  Array.from({ length: count }, (_, index) =>
    codexThread({
      cwd: "/work/app",
      id: `recent_${String(index)}`,
      updatedAt: now - index,
    }),
  );

/** Recent Codex threads in `/work/app` and their ages in seconds. */
const codexListingRecent: readonly (Omit<
  Parameters<typeof codexThread>[0],
  "cwd" | "updatedAt"
> & { readonly age: number })[] = [
  { age: 0, id: "thread_user" },
  { age: 5, historyMode: "paginated", id: "thread_paged" },
  { age: 10, id: "thread_voice", threadSource: "voice_chat" },
  { age: 20, id: "thread_child", parentThreadId: "thread_user" },
  { age: 30, id: "thread_review", threadSource: "guardian_review" },
  { age: 40, id: "thread_maia", originator: "maia_node" },
];

/** The default Codex items: two messages and a three-page history. */
const codexListingItems = () =>
  Object.fromEntries([
    [
      "thread_user",
      [
        {
          content: [{ text: "Fix it", type: "text" }],
          id: "i1",
          type: "userMessage",
        },
        { id: "i2", text: "Done.", type: "agentMessage" },
      ],
    ],
    [
      "thread_paged",
      ["p1", "p2", "p3"].map((id) => ({ id, text: id, type: "agentMessage" })),
    ],
  ]);

/** The default Codex threads and items, each thread updated relative to `now`. */
export const codexListing = (now: number) => ({
  items: codexListingItems(),
  threads: [
    ...codexListingRecent.map(({ age, ...thread }) =>
      codexThread({ ...thread, cwd: "/work/app", updatedAt: now - age }),
    ),
    ...Array.from({ length: 60 }, (_, index) =>
      codexThread({
        cwd: "/work/old",
        id: `thread_old_${String(index)}`,
        updatedAt: now - 100_000 - index,
      }),
    ),
  ],
});

/** A listing window over Codex keys, from `since`, resuming after `after`. */
export const windowOf = (since: number, after?: Position): ListingWindow => ({
  ...(after === undefined ? {} : { after }),
  keyOf: (nativeId) => `codex-cli\u0000${nativeId}`,
  since,
});

/** The cursor of the Codex thread `id` updated at `updatedAt` seconds. */
export const positionOf = (updatedAt: number, id: string): Position => ({
  key: `codex-cli\u0000${id}`,
  time: updatedAt * 1000,
});
