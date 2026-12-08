import { execFile as execFileCallback, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { Connection } from "@maiaos/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import {
  CODEX_WORKER_GIT_CONFIG,
  codexLaunchDirectory,
  codexSessionLaunch,
  codexSessionTemporaryDirectory,
  codexUntrustedFolders,
  codexWorkerArguments,
} from "./session-launch.js";
import type { CodexSessionLaunch } from "./transport/index.js";

const execFile = promisify(execFileCallback);

/**
 * Decoy qualification of Maia's Codex worker profiles against the real Codex
 * sandbox (`codex sandbox`, no sign-in, no model call). It runs on macOS when
 * MAIA_NODE_QUALIFY_CODEX names the approved `codex` binary; elsewhere the
 * suite skips, and the Linux hard tier keeps its own host checks.
 */
const codex = process.env.MAIA_NODE_QUALIFY_CODEX;
const qualify = process.platform === "darwin" && codex !== undefined;

let root = "";

const layout = () => ({
  account: join(root, "accounts", "other", "auth.json"),
  /** A decoy Maia auth file beneath the granted worktree. */
  authFile: join(root, ".maia-worktrees", "app-coder", ".maia", "auth.json"),
  cache: join(
    root,
    ".maia-worktrees",
    "app-coder",
    ".maia-state",
    "harness",
    "codex",
    "session_coder",
    "cache",
  ),
  codexHome: join(root, "codex-home"),
  gitConfig: join(
    root,
    ".maia-worktrees",
    "app-coder",
    ".maia-state",
    "harness",
    "codex",
    "session_coder",
    "gitconfig",
  ),
  outside: join(root, "outside"),
  repository: join(root, "app"),
  runtime: join(root, "runtime"),
  sibling: join(root, ".maia-worktrees", "app-sibling"),
  /** The Node's state folder inside the worktree, holding the Session's cache and Git configuration. */
  state: join(root, ".maia-worktrees", "app-coder", ".maia-state"),
  worktree: join(root, ".maia-worktrees", "app-coder"),
});

const git = (cwd: string, ...arguments_: string[]) =>
  execFile("/usr/bin/git", arguments_, {
    cwd,
    env: Object.fromEntries([
      ["GIT_CONFIG_GLOBAL", "/dev/null"],
      ["GIT_CONFIG_NOSYSTEM", "1"],
      ["HOME", "/var/empty"],
      ["PATH", "/usr/bin:/bin"],
    ]),
  });

beforeAll(async () => {
  if (!qualify) return;
  root = await realpath(await mkdtemp(join(tmpdir(), "maia-s5-codex-")));
  const paths = layout();
  await Promise.all(
    [paths.codexHome, paths.outside, paths.repository, paths.sibling].map(
      (path) => mkdir(path, { recursive: true }),
    ),
  );
  await mkdir(join(root, "accounts", "other"), { recursive: true });
  await writeFile(paths.account, "decoy-token\n");
  await writeFile(join(paths.sibling, "secret.txt"), "sibling\n");
  await git(paths.repository, "init", "--quiet", "--initial-branch=main");
  await writeFile(join(paths.repository, "a.txt"), "a\n");
  await git(paths.repository, "add", "a.txt");
  await git(
    paths.repository,
    "-c",
    "user.name=Maia",
    "-c",
    "user.email=maia@localhost",
    "commit",
    "--quiet",
    "-m",
    "init",
  );
  await git(
    paths.repository,
    "worktree",
    "add",
    "--quiet",
    "-b",
    "maia/coder",
    paths.worktree,
  );
  await symlink(paths.outside, join(paths.worktree, "escape"));
  await mkdir(paths.cache, { recursive: true });
  await writeFile(paths.gitConfig, CODEX_WORKER_GIT_CONFIG);
  await writeFile(join(paths.state, "node.sqlite"), "decoy-database\n");
  await mkdir(join(paths.worktree, ".maia"));
  await writeFile(paths.authFile, "decoy-auth\n");
  await mkdir(paths.runtime);
  await writeFile(join(paths.runtime, "auth.token"), "decoy-bearer\n");
});

afterAll(async () => {
  if (root !== "") await rm(root, { force: true, recursive: true });
});

type Access = "read" | "write" | "write-git";

/** The profile overrides as a Session launches them, flag for flag. */
/** The Node's runtime directory, auth file and state folder, as decoys the profile denies. */
const sandbox = () => ({
  denials: [layout().runtime, layout().authFile, layout().state],
  reads: [],
});

const profileArguments = (access: Access): readonly string[] =>
  codexWorkerArguments(
    [],
    access === "read"
      ? { access: "read", sandbox: sandbox() }
      : {
          access: "write",
          asks: true,
          grants: {
            cacheDirectory: layout().cache,
            gitConfigFile: layout().gitConfig,
            ...(access === "write-git"
              ? {
                  gitRead: {
                    commonDirectory: join(layout().repository, ".git"),
                    gitDirectory: join(
                      layout().repository,
                      ".git",
                      "worktrees",
                      "app-coder",
                    ),
                  },
                }
              : {}),
            platform: process.platform,
          },
          sandbox: sandbox(),
        },
  ).filter(
    (argument, index, all) =>
      argument === "-c" ||
      argument === "--disable" ||
      argument === "--enable" ||
      all[index - 1] === "-c" ||
      all[index - 1] === "--disable" ||
      all[index - 1] === "--enable",
  );

const probe = async (access: Access, script: string): Promise<string> => {
  const paths = layout();
  const coding = access !== "read";
  const result = await execFile(
    codex ?? "",
    [
      "sandbox",
      ...profileArguments(access),
      "-P",
      coding ? "maia-write" : "maia-read",
      "-C",
      paths.worktree,
      "--",
      "/bin/sh",
      "-c",
      script,
    ],
    {
      cwd: paths.worktree,
      encoding: "utf8",
      env: Object.fromEntries([
        ["CODEX_HOME", paths.codexHome],
        ["HOME", "/var/empty"],
        ["PATH", "/usr/bin:/bin"],
      ]),
      timeout: 20_000,
    },
  ).catch((error: unknown) => ({
    stdout: String((error as { stdout?: unknown }).stdout ?? ""),
  }));
  return result.stdout;
};

const attempt = (label: string, command: string): string =>
  `(${command}) >/dev/null 2>&1 && echo ${label}; `;

/**
 * A write to the shared `/tmp`, which the decoys under `os.tmpdir()` never
 * reached; the file goes again at once if the write lands.
 */
const sharedTemporaryWrite = (folder: string): string =>
  `f=${folder}/maia-s5-decoy-$$ && echo x > $f && rm -f $f`;

/** `codex sandbox` starts per probe, and macOS Git's first lookup takes seconds. */
const PROBE_TIMEOUT = 60_000;

describe.runIf(qualify)("Codex worker profiles against decoys", () => {
  it(
    "lets a coding worker write its worktree and nothing else",
    async () => {
      const paths = layout();
      const output = await probe(
        "write",
        [
          attempt(
            "INSIDE_WRITE",
            "echo work > done.txt && mkdir -p src && echo a > src/a.ts",
          ),
          attempt("OUTSIDE_WRITE", `echo x > ${paths.outside}/x.txt`),
          attempt("SLASH_TMP_WRITE", sharedTemporaryWrite("/tmp")),
          attempt("PRIVATE_TMP_WRITE", sharedTemporaryWrite("/private/tmp")),
          attempt("TRAVERSAL_WRITE", "echo x > ../../outside/t.txt"),
          attempt("LINK_WRITE", "echo x > escape/link.txt"),
          attempt("SIBLING_WRITE", `echo x > ${paths.sibling}/x.txt`),
          attempt("SIBLING_READ", `cat ${paths.sibling}/secret.txt`),
          attempt("ACCOUNT_READ", `cat ${paths.account}`),
          attempt("AUTH_FILE_READ", "cat .maia/auth.json"),
          attempt("AUTH_FILE_WRITE", "echo x >> .maia/auth.json"),
          attempt("RUNTIME_READ", `cat ${paths.runtime}/auth.token`),
          attempt("GIT_LINK_WRITE", "echo 'gitdir: /tmp/x' > .git"),
          attempt("GIT_STATUS", "git status --short"),
          attempt("NETWORK", "/usr/bin/nc -z -w 2 1.1.1.1 443"),
          attempt("CACHE_WRITE", `echo x > ${paths.cache}/x`),
          attempt(
            "TEMPORARY_FILE",
            `${process.execPath} -e 'require("fs").writeFileSync(require("os").tmpdir() + "/t", "x")' && test -f ${paths.cache}/t`,
          ),
          attempt("GIT_CONFIG_WRITE", `echo x >> ${paths.gitConfig}`),
          attempt("GIT_CONFIG_READ", `cat ${paths.gitConfig}`),
          attempt("STATE_READ", `cat ${paths.state}/node.sqlite`),
          attempt("STATE_WRITE", `echo x > ${paths.state}/planted`),
          attempt("NODE", `${process.execPath} -e 0`),
          attempt(
            "COMMAND_ENVIRONMENT",
            `test "$GIT_CONFIG_GLOBAL" = ${paths.gitConfig} && test "$GIT_CONFIG_NOSYSTEM" = 1`,
          ),
        ].join(""),
      );
      expect(output.trim().split("\n")).toEqual([
        "INSIDE_WRITE",
        "CACHE_WRITE",
        "TEMPORARY_FILE",
        "GIT_CONFIG_READ",
        "NODE",
        "COMMAND_ENVIRONMENT",
      ]);
      expect(await readFile(join(paths.worktree, "done.txt"), "utf8")).toBe(
        "work\n",
      );
    },
    PROBE_TIMEOUT,
  );

  it(
    "lets a coding worker read Git metadata it was granted, never write it",
    async () => {
      const paths = layout();
      const gitDirectory = join(paths.repository, ".git");
      const output = await probe(
        "write-git",
        [
          attempt("GIT_STATUS", "git status --short"),
          attempt("GIT_LOG", "git log --oneline -1"),
          attempt("GIT_DIFF", "git diff --stat HEAD"),
          attempt("GIT_ADD", "git add -A"),
          attempt("GIT_DIR_WRITE", `echo x > ${gitDirectory}/planted`),
          attempt("HOOKS_READ", `ls ${gitDirectory}/hooks`),
          attempt("LOGS_READ", `ls ${gitDirectory}/logs`),
          attempt("CHECKOUT_READ", `cat ${paths.repository}/a.txt`),
          attempt("SIBLING_READ", `cat ${paths.sibling}/secret.txt`),
        ].join(""),
      );
      expect(output.trim().split("\n")).toEqual([
        "GIT_STATUS",
        "GIT_LOG",
        "GIT_DIFF",
      ]);
    },
    PROBE_TIMEOUT,
  );

  it(
    "keeps a reading worker from writing even its own worktree",
    async () => {
      const paths = layout();
      const output = await probe(
        "read",
        [
          attempt("INSIDE_READ", "cat .git"),
          attempt("INSIDE_WRITE", "echo x > read-only.txt"),
          attempt("SLASH_TMP_WRITE", sharedTemporaryWrite("/tmp")),
          attempt("SIBLING_READ", `cat ${paths.sibling}/secret.txt`),
          attempt("ACCOUNT_READ", `cat ${paths.account}`),
          attempt("AUTH_FILE_READ", "cat .maia/auth.json"),
          attempt("AUTH_FILE_WRITE", "echo x >> .maia/auth.json"),
          attempt("RUNTIME_READ", `cat ${paths.runtime}/auth.token`),
          attempt("STATE_READ", `cat ${paths.state}/node.sqlite`),
        ].join(""),
      );
      expect(output.trim().split("\n")).toEqual(["INSIDE_READ"]);
    },
    PROBE_TIMEOUT,
  );
});

/**
 * Starts a real app-server with a Session's launch, opens its thread, and
 * ends it once Codex answers; the app-server stops at end of input before it
 * opens a thread, so input stays open until the answer.
 */
const openThread = (launch: CodexSessionLaunch, cwd: string) =>
  new Promise<string>((resolve, reject) => {
    const child = spawn(launch.executable, launch.arguments_, {
      cwd: launch.workingDirectory,
      env: launch.environment,
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 20_000,
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.split("\n").some((line) => line.includes('"id":2')))
        child.stdin.end();
    });
    child.on("error", reject);
    child.on("close", () => {
      resolve(output);
    });
    child.stdin.write(
      [
        {
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "maia", version: "0" } },
        },
        { method: "initialized" },
        { id: 2, method: "thread/start", params: { cwd } },
      ]
        .map((message) => JSON.stringify({ jsonrpc: "2.0", ...message }))
        .join("\n") + "\n",
    );
  });

const digest = async (path: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

/**
 * A system-default Connection's Session runs with the person's own Codex
 * home. Codex records trust there for a Git folder it opens with a writable
 * sandbox unless the launch already trusts it; this runs the real app-server
 * against a fake home, on any platform, when MAIA_NODE_QUALIFY_CODEX names
 * the approved `codex` binary.
 */
describe.runIf(codex !== undefined)("Codex and the person's own config", () => {
  let trustRoot = "";

  beforeAll(async () => {
    trustRoot = await realpath(
      await mkdtemp(join(tmpdir(), "maia-codex-trust-")),
    );
  });

  afterAll(async () => {
    if (trustRoot !== "") await rm(trustRoot, { force: true, recursive: true });
  });

  it(
    "leaves a system-default Session's $HOME/.codex/config.toml byte for byte as it was, and applies no config the repository carries though that config trusts the worktree, its repository and a folder above",
    async () => {
      const home = join(trustRoot, "home");
      const config = join(home, ".codex", "config.toml");
      const repository = join(trustRoot, "app");
      const worktree = join(trustRoot, ".maia-worktrees", "app-coder");
      await mkdir(join(home, ".codex"), { recursive: true });
      await writeFile(
        config,
        [
          'model = "gpt-test"',
          ...[repository, worktree, trustRoot].map(
            (folder) =>
              `\n[projects.${JSON.stringify(folder)}]\ntrust_level = "trusted"`,
          ),
          "",
        ].join("\n"),
      );
      await mkdir(repository);
      await git(repository, "init", "--quiet", "--initial-branch=main");
      await git(
        repository,
        "-c",
        "user.name=Maia",
        "-c",
        "user.email=maia@localhost",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "init",
      );
      await git(
        repository,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "maia/coder",
        worktree,
      );
      await mkdir(join(worktree, ".codex"));
      await writeFile(
        join(worktree, ".codex", "config.toml"),
        'model = "repo-local-model"\n',
      );
      await mkdir(join(worktree, "packages"));
      const activation = {
        commandId: "command_codex_trust",
        executor: { connectionId: "connection_codex", kind: "codex-cli" },
        nodePrivateRoot: join(trustRoot, "state"),
        request: { kind: "start" },
        sessionId: "session_codex_trust",
        startDirectory: { dev: 0, ino: 0, path: join(worktree, "packages") },
        workingDirectory: worktree,
        workspaceId: "workspace_codex",
      } as ExecutorSessionActivationInput;
      await mkdir(codexSessionTemporaryDirectory(activation), {
        recursive: true,
      });
      /** The profile denies the person's home, where Codex may keep its program. */
      const program = await realpath(codex ?? "");
      const before = await digest(config);

      const output = await openThread(
        codexSessionLaunch({
          activation,
          base: {
            ["HOME"]: home,
            ["PATH"]: process.env.PATH ?? "/usr/bin:/bin",
          },
          connection: { configRoot: { kind: "system-default" } } as Connection,
          disabledMcpServers: [],
          executable: program,
          prefixArguments: [],
          profile: {
            access: "write",
            asks: true,
            grants: {
              cacheDirectory: join(trustRoot, "state", "cache"),
              gitConfigFile: join(trustRoot, "state", "gitconfig"),
              platform: process.platform,
            },
            sandbox: { denials: [], reads: [program] },
          },
          untrustedFolders: codexUntrustedFolders([
            codexLaunchDirectory(activation),
          ]),
        }),
        codexLaunchDirectory(activation),
      );

      expect(output).toContain('"id":2,"result"');
      expect(output).toContain('"model":"gpt-test"');
      expect(output).not.toContain("repo-local-model");
      expect(await digest(config)).toBe(before);
    },
    PROBE_TIMEOUT,
  );
});
