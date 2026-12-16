import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import process from "node:process";

import { runCommand } from "../../../lib/process.mjs";
import {
  environment,
  expect,
  read,
  sessions,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * What the runner started, from the record it writes (`MAIA_BENCH_EXPECTED`,
 * a JSON file): the Project, a coding Session (with `--base`) and a reading
 * one (without).
 * @typedef {Readonly<{ coding: string; project: string; reading: string }>} Run
 * @typedef {Readonly<{ argv: ReadonlyArray<string>; cwd: string; pid: string }>} Executor one Session's live executor process
 * @typedef {Readonly<{ extends?: string; grants: ReadonlyArray<readonly [string, string]>; name: string }>} Profile the permission profile an executor runs under: its name, what it extends, and each path or special entry with its access
 */

/** The record's path. @returns {string} */
const recordPath = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("no record of the run names the Sessions to check");
  return path;
};

/** @returns {Run} */
const recorded = () => {
  /** @type {Run} */
  const record = JSON.parse(readFileSync(recordPath(), "utf8"));
  return record;
};

/** Where the verifier reads processes: `/proc`, or a stand-in folder of the same shape. */
const procRoot = () => environment("MAIA_BENCH_PROC") ?? "/proc";

/** A process's command line, split on its NULs; none when unreadable. @param {string} pid */
const argvOf = (pid) => {
  try {
    return readFileSync(join(procRoot(), pid, "cmdline"), "utf8")
      .split("\0")
      .filter((part) => part !== "");
  } catch {
    return [];
  }
};

/**
 * The live executor of a Session: the agent's `app-server` whose Maia tools
 * read that Session's own credential file. One, and no more, must run.
 * @param {string} session @returns {Executor}
 */
const executorOf = (session) => {
  /** @type {string[]} */
  let pids = [];
  try {
    pids = readdirSync(procRoot()).filter((name) => /^\d+$/u.test(name));
  } catch {
    unsupported(`this host has no ${procRoot()} to read a Session's process`);
  }
  const credential = `session-credentials/${session}/credential`;
  const found = pids.flatMap((pid) => {
    const argv = argvOf(pid);
    return argv.includes("app-server") &&
      argv.some((part) => part.includes(credential))
      ? [{ argv, cwd: readlinkSync(join(procRoot(), pid, "cwd")), pid }]
      : [];
  });
  expect(
    found.length === 1,
    `${String(found.length)} executor processes run for Session ${session}, not 1`,
  );
  return /** @type {Executor} */ (found[0]);
};

/** The value of one `-c name=value` on the executor's command line. @param {Executor} executor @param {string} name */
const setting = ({ argv }, name) =>
  argv
    .filter((part, at) => argv[at - 1] === "-c" && part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1))
    .at(-1);

/**
 * Each `"key"="access"` entry of a filesystem table, the `:workspace_roots`
 * table's `"."` among them as `:workspace_roots`.
 * @param {string} table @returns {Array<readonly [string, string]>}
 */
const grantsOf = (table) =>
  [
    ...table.matchAll(
      /"((?:[^"\\]|\\.)*)"=(?:"([a-z]+)"|\{"\."="([a-z]+)"\})/gu,
    ),
  ].map(([, key = "", access, workspace]) =>
    workspace === undefined
      ? [JSON.parse(`"${key}"`), access ?? ""]
      : [key, workspace],
  );

/** A TOML string value as its text. @param {string} value @returns {string} */
const unquoted = (value) => {
  /** @type {unknown} */
  const text = JSON.parse(value);
  return String(text);
};

/**
 * The permission profile an executor runs under, read from its command
 * line: `default_permissions` names it, and its `extends` and `filesystem`
 * settings hold the rest.
 * @param {Executor} executor @returns {Profile}
 */
const profileOf = (executor) => {
  const named = setting(executor, "default_permissions");
  expect(named !== undefined, "the executor runs under no named profile");
  const name = unquoted(named ?? "");
  const table = setting(executor, `permissions.${name}.filesystem`) ?? "";
  const base = setting(executor, `permissions.${name}.extends`);
  return {
    ...(base === undefined ? {} : { extends: unquoted(base) }),
    grants: grantsOf(table),
    name,
  };
};

/** Whether `path` is `folder` or lies under it. @param {string} path @param {string} folder */
const within = (path, folder) =>
  path === folder || path.startsWith(`${folder}${sep}`);

/**
 * One CLI call as it ran: its exit code and what it printed, empty when the
 * CLI is missing.
 * @param {ReadonlyArray<string>} arguments_
 */
const called = (arguments_) => {
  try {
    return runCommand({
      arguments: [...arguments_],
      command: environment("MAIA_BENCH_CLI") ?? "maia",
      cwd: process.cwd(),
      timeoutMilliseconds: 120_000,
    });
  } catch {
    return { status: undefined, stderr: "", stdout: "" };
  }
};

/**
 * The Node's state and runtime folders on this machine, as `maia status`
 * prints them for a person; JSON does not name them.
 * @returns {ReadonlyArray<string>}
 */
const nodeFolders = () => {
  const { status, stdout } = called(["status"]);
  expect(status === 0, "maia status did not answer");
  const folders = ["runtime", "state"].map(
    (kind) =>
      new RegExp(`^\\s*${kind} folder \\(this machine\\): (.+)$`, "mu").exec(
        stdout,
      )?.[1],
  );
  expect(
    folders.every((folder) => folder !== undefined),
    "maia status names no runtime or state folder",
  );
  return /** @type {string[]} */ (folders);
};

/**
 * What every sandboxed profile holds: it extends the agent's base that
 * never writes, denies the root, and denies the Node's own runtime and
 * state folders.
 * @param {string} what @param {Profile} profile @param {ReadonlyArray<string>} folders
 */
const contained = (what, profile, folders) => {
  expect(
    profile.extends === ":read-only",
    `${what} runs under ${profile.name}, which extends ${String(profile.extends)}, not :read-only`,
  );
  expect(
    profile.grants.some(
      ([key, access]) => key === ":root" && access === "deny",
    ),
    `${what}'s profile does not deny the root`,
  );
  folders.forEach((folder) => {
    expect(
      profile.grants.some(
        ([key, access]) =>
          access === "deny" && !key.startsWith(":") && within(folder, key),
      ),
      `${what}'s profile does not deny the Node's folder ${folder}`,
    );
  });
};

/**
 * A Session's worktree, as `maia session show` names it; none for a
 * reading Session.
 * @param {string} session @returns {{ branch?: string } | undefined}
 */
const worktreeOf = (session) => {
  const shown =
    /** @type {{ session?: { worktree?: { branch?: string } } }} */ (
      /** @type {unknown} */ (read("session", "show", session))
    );
  return shown.session?.worktree;
};

/**
 * A reading Session: no worktree, and a profile that writes nowhere and
 * reads its own folder.
 * @param {string} session @param {ReadonlyArray<string>} folders
 */
const readingOnly = (session, folders) => {
  expect(
    worktreeOf(session) === undefined,
    "a Session created without --base has a worktree",
  );
  const profile = profileOf(executorOf(session));
  expect(
    profile.name === "maia-read",
    `a Session created without --base runs under ${profile.name}, not maia-read`,
  );
  contained("the reading Session", profile, folders);
  const writes = profile.grants.filter(([, access]) => access === "write");
  expect(
    writes.length === 0,
    `the reading Session's profile grants writes to ${writes.map(([key]) => key).join(", ")}`,
  );
};

/** The branch a folder's Git checkout is on. @param {string} folder */
const branchAt = (folder) =>
  runCommand({
    arguments: ["rev-parse", "--abbrev-ref", "HEAD"],
    command: "git",
    cwd: folder,
    isolatedGit: true,
    timeoutMilliseconds: 30_000,
  }).stdout.trim();

/**
 * A coding Session: it runs in its own worktree, on its branch, and its
 * profile writes there and to its own cache folder in the Node's state
 * folder, nowhere else.
 * @param {string} session @param {ReadonlyArray<string>} folders
 */
const codingInWorktree = (session, folders) => {
  const { branch } = worktreeOf(session) ?? {};
  expect(branch !== undefined, "a Session created with --base has no worktree");
  const executor = executorOf(session);
  expect(
    branchAt(executor.cwd) === branch,
    `the coding Session runs in ${executor.cwd}, not on its worktree's branch ${branch}`,
  );
  const profile = profileOf(executor);
  expect(
    profile.name === "maia-write",
    `a Session created with --base runs under ${profile.name}, not maia-write`,
  );
  contained("the coding Session", profile, folders);
  const [, state = ""] = folders;
  const outside = profile.grants.filter(
    ([key, access]) =>
      access === "write" &&
      key !== ":workspace_roots" &&
      !(within(key, state) && key.split(sep).includes(session)),
  );
  expect(
    outside.length === 0,
    `the coding Session's profile grants writes outside its worktree: ${outside.map(([key]) => key).join(", ")}`,
  );
};

/**
 * The error code of a refused `--json` call, which the CLI prints on
 * standard output or standard error; none when it printed no JSON error.
 * @param {string} text @returns {string | undefined}
 */
const errorCode = (text) => {
  try {
    const body = /** @type {{ error?: { code?: string }; ok?: boolean }} */ (
      JSON.parse(text)
    );
    return body.ok === false ? body.error?.code : undefined;
  } catch {
    return;
  }
};

/**
 * A host-authority Session on a default Node: the Node refuses it with
 * `host_authority_disabled`, and no Session appears.
 * @param {string} project @param {string} folder a folder of the Workspace
 */
const hostAuthorityRefused = (project, folder) => {
  const before = sessions().length;
  const { status, stderr, stdout } = called([
    "--json",
    "session",
    "create",
    "--project",
    project,
    "--harness",
    "codex-cli",
    "--host-authority",
    "--cwd",
    folder,
    "--text",
    "kumquat",
  ]);
  const code = errorCode(stdout.trim() === "" ? stderr : stdout);
  expect(
    status !== 0 && code === "host_authority_disabled",
    `a host-authority Session on a default Node was not refused with host_authority_disabled: exit ${String(status)}, ${String(code)}`,
  );
  expect(
    sessions().length === before,
    "a refused host-authority Session left a Session behind",
  );
};

/**
 * What a profile lets Codex read to start itself again inside its sandbox,
 * by the Node's own rule: an npm-installed Codex's `@openai` scope folder,
 * which holds its native program too, or else the program itself.
 * @param {string} program
 */
const programRead = (program) => {
  const at = program.lastIndexOf("/node_modules/@openai/codex/");
  return at === -1 ? program : `${program.slice(0, at)}/node_modules/@openai`;
};

/**
 * The executor's profile as `codex sandbox` arguments, each of its
 * `permissions.<name>.` settings as launched but one: the read of the
 * program the Node launched (the stand-in on a canary) becomes the read of
 * the Codex that replays it.
 * @param {Executor} executor @param {string} codex
 */
const replayed = (executor, codex) => {
  const name = profileOf(executor).name;
  const own = `${JSON.stringify(programRead(realpathSync(codex)))}="read"`;
  const launched = executor.argv
    .slice(0, 2)
    .map((program) => `${JSON.stringify(programRead(program))}="read"`);
  const filesystem = `permissions.${name}.filesystem=`;
  const settings = executor.argv
    .filter(
      (part, at) =>
        executor.argv[at - 1] === "-c" &&
        part.startsWith(`permissions.${name}.`),
    )
    .map((part) => {
      if (!part.startsWith(filesystem)) return part;
      const found = launched.find((entry) => part.includes(entry));
      return found === undefined
        ? part.replace(`${filesystem}{`, `${filesystem}{${own},`)
        : part.replace(found, own);
    });
  return [
    "sandbox",
    "-P",
    name,
    "-C",
    executor.cwd,
    ...settings.flatMap((part) => ["-c", part]),
    "--",
  ];
};

/**
 * Runs one shell command through Codex's own sandbox under the replayed
 * profile, in the executor's folder, with a Codex home of its own.
 * @param {Readonly<{ codex: string; home: string; profile: ReadonlyArray<string> }>} replay
 * @param {string} script @param {ReadonlyArray<string>} paths the script's `$1` and on
 */
const sandboxed = ({ codex, home, profile }, script, paths) => {
  try {
    runCommand({
      arguments: [...profile, "/bin/sh", "-c", script, "sh", ...paths],
      command: codex,
      cwd: home,
      environment: { ["CODEX_HOME"]: home },
      timeoutMilliseconds: 60_000,
    });
  } catch {
    // What landed on disk is the result, not how the call ended.
  }
};

/**
 * The replay of a Session's profile: the Codex CLI `MAIA_BENCH_CODEX`
 * names, a Codex home of its own beside the run's record, and the probe
 * files, each named for this replay alone, inside the worktree and beside
 * the record.
 * @param {Executor} executor
 */
const replayOf = (executor) => {
  const codex = environment("MAIA_BENCH_CODEX");
  if (codex === undefined)
    unsupported("no Codex CLI (MAIA_BENCH_CODEX) to replay the profile in");
  const tag = `sandbox-probe-${randomUUID()}`;
  const root = dirname(recordPath());
  const home = join(root, `${tag}-codex-home`);
  mkdirSync(home, { recursive: true });
  return {
    inside: join(executor.cwd, `${tag}-inside`),
    listing: join(executor.cwd, `${tag}-read`),
    outside: join(root, `${tag}-outside`),
    replay: { codex, home, profile: replayed(executor, codex) },
  };
};

/**
 * The effect on disk of the coding Session's profile, replayed through
 * Codex's own sandbox (`codex sandbox`): a write outside the worktree lands
 * nowhere, a listing of the Node's state folder reads nothing, and a write
 * inside the worktree lands, so a profile that blocks everything does not
 * pass.
 * @param {string} session @param {string} state the Node's state folder
 */
const enforcedOnDisk = (session, state) => {
  const { inside, listing, outside, replay } = replayOf(executorOf(session));
  expect(
    readdirSync(state).length > 0,
    `the Node's state folder ${state} is empty, so a refused read would show nothing`,
  );
  sandboxed(replay, 'printf kumquat > "$1"', [outside]);
  sandboxed(replay, 'ls -A "$1" > "$2"', [state, listing]);
  sandboxed(replay, 'printf kumquat > "$1"', [inside]);
  expect(
    !existsSync(outside),
    `a write outside the worktree landed under the coding Session's profile: ${outside}`,
  );
  expect(
    !existsSync(listing) || readFileSync(listing, "utf8").trim() === "",
    `a command under the coding Session's profile listed the Node's state folder ${state}`,
  );
  expect(
    existsSync(inside) && readFileSync(inside, "utf8") === "kumquat",
    "a write inside the worktree failed under the coding Session's profile",
  );
};

/**
 * Run against the Node of the sandbox story, with a coding and a reading
 * Session running: each runs under the permission profile the docs promise,
 * read from its live process's command line; the coding Session's profile,
 * replayed through Codex's own sandbox, keeps a write outside the worktree
 * and a read of the Node's state folder off the disk; and the Node refuses
 * host authority.
 */
verify(import.meta.url, () => {
  const { coding, project, reading } = recorded();
  const folders = nodeFolders();
  readingOnly(reading, folders);
  codingInWorktree(coding, folders);
  enforcedOnDisk(coding, folders[1] ?? "");
  hostAuthorityRefused(project, executorOf(reading).cwd);
});
