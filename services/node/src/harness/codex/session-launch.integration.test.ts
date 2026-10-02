import { execFile as execFileCallback } from "node:child_process";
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

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { codexWorkerArguments } from "./session-launch.js";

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
  codexHome: join(root, "codex-home"),
  outside: join(root, "outside"),
  sibling: join(root, ".maia-worktrees", "app-sibling"),
  worktree: join(root, ".maia-worktrees", "app-coder"),
});

beforeAll(async () => {
  if (!qualify) return;
  root = await realpath(await mkdtemp(join(tmpdir(), "maia-s5-codex-")));
  const paths = layout();
  await Promise.all(
    [paths.codexHome, paths.outside, paths.sibling, paths.worktree].map(
      (path) => mkdir(path, { recursive: true }),
    ),
  );
  await mkdir(join(root, "accounts", "other"), { recursive: true });
  await writeFile(paths.account, "decoy-token\n");
  await writeFile(join(paths.sibling, "secret.txt"), "sibling\n");
  await writeFile(join(paths.worktree, ".git"), "gitdir: /nowhere\n");
  await symlink(paths.outside, join(paths.worktree, "escape"));
});

afterAll(async () => {
  if (root !== "") await rm(root, { force: true, recursive: true });
});

/** The profile overrides as a Session launches them, flag for flag. */
const profileArguments = (access: "read" | "write"): readonly string[] =>
  codexWorkerArguments([], access).filter(
    (argument, index, all) =>
      argument === "-c" ||
      argument === "--disable" ||
      all[index - 1] === "-c" ||
      all[index - 1] === "--disable",
  );

const probe = async (
  access: "read" | "write",
  script: string,
): Promise<string> => {
  const paths = layout();
  const result = await execFile(
    codex ?? "",
    [
      "sandbox",
      ...profileArguments(access),
      "-P",
      access === "write" ? "maia-write" : "maia-read",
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

describe.runIf(qualify)("Codex worker profiles against decoys", () => {
  it("lets a coding worker write its worktree and nothing else", async () => {
    const paths = layout();
    const output = await probe(
      "write",
      [
        attempt(
          "INSIDE_WRITE",
          "echo work > done.txt && mkdir -p src && echo a > src/a.ts",
        ),
        attempt("OUTSIDE_WRITE", `echo x > ${paths.outside}/x.txt`),
        attempt("TRAVERSAL_WRITE", "echo x > ../../outside/t.txt"),
        attempt("LINK_WRITE", "echo x > escape/link.txt"),
        attempt("SIBLING_WRITE", `echo x > ${paths.sibling}/x.txt`),
        attempt("SIBLING_READ", `cat ${paths.sibling}/secret.txt`),
        attempt("ACCOUNT_READ", `cat ${paths.account}`),
        attempt("GIT_LINK_WRITE", "echo 'gitdir: /tmp/x' > .git"),
        attempt("NETWORK", "/usr/bin/nc -z -w 2 1.1.1.1 443"),
      ].join(""),
    );
    expect(output.trim().split("\n")).toEqual(["INSIDE_WRITE"]);
    expect(await readFile(join(paths.worktree, "done.txt"), "utf8")).toBe(
      "work\n",
    );
  });

  it("keeps a reading worker from writing even its own worktree", async () => {
    const paths = layout();
    const output = await probe(
      "read",
      [
        attempt("INSIDE_READ", "cat .git"),
        attempt("INSIDE_WRITE", "echo x > read-only.txt"),
        attempt("SIBLING_READ", `cat ${paths.sibling}/secret.txt`),
        attempt("ACCOUNT_READ", `cat ${paths.account}`),
      ].join(""),
    );
    expect(output.trim().split("\n")).toEqual(["INSIDE_READ"]);
  });
});
