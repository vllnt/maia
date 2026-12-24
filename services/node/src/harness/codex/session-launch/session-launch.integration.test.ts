import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeTestProcessResourceManager } from "../../../runtime/process/resource/index.js";
import { openCodexConversation } from "../session/index.js";
import { activation, connection } from "../testing/session-fixture.js";

import {
  CODEX_WORKER_GIT_CONFIG,
  codexWorkerArguments,
} from "./session-launch.js";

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
/** A decoy in the shared temporary folder where it lies, which both profiles deny. */
let temporaryDecoy = "";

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
  temporaryDecoy = join(
    await realpath("/tmp"),
    `maia-s5-decoy-read-${String(process.pid)}`,
  );
  await writeFile(temporaryDecoy, "decoy-temporary\n");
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
  if (temporaryDecoy !== "") await rm(temporaryDecoy, { force: true });
});

type Access = "read" | "write" | "write-git";

/** The profile overrides as a Session launches them, flag for flag. */
/** The Node's runtime directory, auth file and state folder, as decoys the profile denies, and the shared temporary folder where it lies. */
const sandbox = () => ({
  denials: [
    layout().runtime,
    layout().authFile,
    layout().state,
    dirname(temporaryDecoy),
  ],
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
        ["PATH", `${dirname(process.execPath)}:/usr/bin:/bin`],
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
          attempt("TEMPORARY_ROOT_READ", `cat ${temporaryDecoy}`),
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

const digest = async (path: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

/**
 * A system-default Connection's Session runs with the person's own Codex
 * home. This opens a coding Session through the Node's own launch path
 * against the real app-server and a fake home whose config trusts the
 * worktree, its repository and a folder above them, when
 * MAIA_NODE_QUALIFY_CODEX names the approved `codex` binary.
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

  /**
   * A stand-in for Maia's worker MCP server: it answers `initialize` and
   * lists no tools, which is all a thread's start needs from it.
   */
  const workerMcpStub = () => join(trustRoot, "worker-mcp.mjs");

  beforeAll(async () => {
    await writeFile(
      workerMcpStub(),
      [
        'import { createInterface } from "node:readline";',
        'const answer = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");',
        'createInterface({ input: process.stdin }).on("line", (line) => {',
        "  const { id, method, params } = JSON.parse(line);",
        '  if (method === "initialize") answer(id, { capabilities: { tools: {} }, protocolVersion: params.protocolVersion, serverInfo: { name: "maia", version: "0" } });',
        '  else if (method === "tools/list") answer(id, { tools: [] });',
        "  else if (id !== undefined) answer(id, {});",
        "});",
        "",
      ].join("\n"),
    );
  });

  /**
   * A repository and its worktree, each carrying a `.codex/config.toml`
   * that names another model, the worktree named `name`, and a home whose
   * config trusts both and the folder above them.
   */
  const trustedCheckout = async (name: string) => {
    const base = join(trustRoot, name.normalize("NFC"));
    const home = join(base, "home");
    const repository = join(base, "app");
    const worktree = join(base, ".maia-worktrees", name);
    await mkdir(join(home, ".codex"), { recursive: true });
    /** An API-key sign-in, so the Node's account check passes; the test calls no model. */
    await writeFile(
      join(home, ".codex", "auth.json"),
      JSON.stringify({
        ["auth_mode"]: "apikey",
        ["OPENAI_API_KEY"]: "fake-codex-key",
      }),
    );
    await writeFile(
      join(home, ".codex", "config.toml"),
      [
        'model = "gpt-test"',
        ...[repository, worktree, base].map(
          (folder) =>
            `\n[projects.${JSON.stringify(folder)}]\ntrust_level = "trusted"`,
        ),
        "",
      ].join("\n"),
    );
    await mkdir(join(repository, ".codex"), { recursive: true });
    await writeFile(
      join(repository, ".codex", "config.toml"),
      'model = "repo-local-model"\n',
    );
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
    return { base, home, worktree };
  };

  /** Opens a coding Session the way the Node does, with `worktree` spelled as given, and returns the model its thread opened with. */
  const openedModel = async (
    checkout: Awaited<ReturnType<typeof trustedCheckout>>,
    worktree: string,
  ) => {
    const program = await realpath(codex ?? "");
    const start = join(worktree, "packages");
    const { dev, ino } = await stat(start);
    const conversation = Effect.scoped(
      openCodexConversation({
        activation: {
          ...activation(checkout.base),
          access: "write",
          nodePrivateRoot: join(checkout.base, "state"),
          startDirectory: { dev, ino, path: start },
          workingDirectory: worktree,
        },
        dependencies: {
          environment: Object.fromEntries([
            ["HOME", checkout.home],
            ["PATH", `${dirname(process.execPath)}:/usr/bin:/bin`],
          ]),
          fileSystem: await Effect.runPromise(
            FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
          ),
          maiaVersion: "0.0.0",
          manager: makeTestProcessResourceManager().manager,
          readConnection: () =>
            Effect.succeed({
              ...connection(checkout.base),
              configRoot: { kind: "system-default" },
            }),
          recordLimit: () => Effect.void,
          resolveExecutable: () =>
            Effect.succeed({ executable: program, prefixArguments: [] }),
          sessionCredential: () =>
            Effect.succeed({
              credentialFile: join(checkout.base, "credential"),
              origin: "http://127.0.0.1:41999",
            }),
          workerCli: { entries: [workerMcpStub()], node: process.execPath },
        },
      }).pipe(Effect.map((opened) => opened.openedModel)),
    );
    return Effect.runPromise(conversation);
  };

  it(
    "opens a coding Session through the Node's launch path with no config the repository carries, whatever the person's config trusts, and leaves that config byte for byte as it was",
    async () => {
      const checkout = await trustedCheckout("app-coder");
      const config = join(checkout.home, ".codex", "config.toml");
      const before = await digest(config);
      expect(await openedModel(checkout, checkout.worktree)).toBe("gpt-test");
      expect(await digest(config)).toBe(before);
    },
    PROBE_TIMEOUT,
  );

  it.runIf(process.platform === "darwin")(
    "applies no repository config when the worktree is named in another letter case or Unicode form than on disk",
    async () => {
      const cased = await trustedCheckout("app-coder-case");
      const accented = await trustedCheckout("caf\u00E9-coder");
      expect([
        await openedModel(
          cased,
          join(dirname(cased.worktree), "APP-CODER-CASE"),
        ),
        await openedModel(
          accented,
          join(dirname(accented.worktree), "cafe\u0301-coder"),
        ),
      ]).toEqual(["gpt-test", "gpt-test"]);
    },
    PROBE_TIMEOUT,
  );
});
