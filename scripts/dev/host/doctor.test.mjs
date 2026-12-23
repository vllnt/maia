import assert from "node:assert/strict";
import console from "node:console";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import { checkCommitSigning, checkSharedCache, report } from "./doctor.mjs";

/**
 * A fixture repository with the given local Git configuration. The checks
 * read it with the user's global configuration shut out.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<Record<string, string>>} config
 */
const signingCheck = (context, config) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-doctor-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  Object.entries(config).forEach(([name, value]) => {
    runIsolatedGit({ arguments: ["config", name, value], cwd: root });
  });
  return checkCommitSigning({ isolatedGit: true, root });
};

const ssh = { ["gpg.format"]: "ssh" };
const sshKey = {
  ...ssh,
  ["user.signingkey"]: "/home/user/.ssh/id_ed25519.pub",
};
const noSshKey =
  "gpg.format is ssh but no user.signingkey or gpg.ssh.defaultKeyCommand";

void test("warns when commits are not signed by default", (context) => {
  const result = signingCheck(context, {});
  assert.equal(result.passed, false);
  assert.equal(result.advisory, true);
  assert.equal(result.name, "commit signing");
  assert.equal(result.detail, "commit.gpgsign is not true");
  assert.match(result.fix, /git config commit\.gpgsign true/u);
  assert.match(result.fix, /git config user\.signingkey <key>/u);
  assert.equal(
    signingCheck(context, { ["commit.gpgsign"]: "false", ...sshKey }).detail,
    "commit.gpgsign is not true",
    "a key does not turn signing on",
  );
});

void test("warns for SSH signing without a key", (context) => {
  assert.equal(
    signingCheck(context, { ["commit.gpgsign"]: "true", ...ssh }).detail,
    noSshKey,
  );
  assert.equal(
    signingCheck(context, ssh).detail,
    `commit.gpgsign is not true, ${noSshKey}`,
  );
});

void test("passes when commits are signed with a key Git can find", (context) => {
  const signs = { ["commit.gpgsign"]: "true" };
  const result = signingCheck(context, { ...signs, ...sshKey });
  assert.equal(result.passed, true);
  assert.equal(result.detail, "");
  assert.equal(
    signingCheck(context, { ["commit.gpgsign"]: "yes", ...sshKey }).passed,
    true,
    "Git reads yes as true",
  );
  assert.equal(
    signingCheck(context, {
      ...signs,
      ...ssh,
      ["gpg.ssh.defaultKeyCommand"]: "ssh-add -L",
    }).passed,
    true,
    "an SSH key from a command",
  );
  assert.equal(
    signingCheck(context, signs).passed,
    true,
    "GPG picks its default key",
  );
  assert.equal(
    signingCheck(context, { ...signs, ["gpg.format"]: "x509" }).passed,
    true,
    "X.509 picks its default key",
  );
});

void test("warns for a private Turborepo cache and passes for a link to the shared one", (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-doctor-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const cache = join(root, "checkout", ".cache", "turbo");
  assert.equal(checkSharedCache(join(root, "checkout")).passed, false);
  assert.equal(
    checkSharedCache(join(root, "checkout")).detail,
    "no .cache/turbo yet",
  );
  mkdirSync(cache, { recursive: true });
  const result = checkSharedCache(join(root, "checkout"));
  assert.deepEqual(
    [result.passed, result.advisory, result.name, result.detail],
    [false, true, "shared Turborepo cache", ""],
  );
  assert.match(result.fix, /pnpm dev:worktree adopt/u);
  rmSync(cache, { recursive: true });
  mkdirSync(join(root, "shared"));
  symlinkSync(join(root, "shared"), cache, "dir");
  assert.equal(checkSharedCache(join(root, "checkout")).passed, true);
});

void test("a warning leaves the doctor passing; a failure does not", (context) => {
  /** @type {Array<string>} */
  const lines = [];
  context.mock.method(console, "info", (/** @type {string} */ line) => {
    lines.push(line);
  });
  context.mock.method(console, "error", (/** @type {string} */ line) => {
    lines.push(line);
  });
  const base = { detail: "", fix: "do it", name: "a check" };
  assert.equal(
    report([
      { ...base, advisory: true, passed: false },
      { ...base, advisory: false, passed: true },
    ]),
    true,
  );
  assert.deepEqual(lines, ["WARN a check", "  do it", "PASS a check"]);
  assert.equal(report([{ ...base, advisory: false, passed: false }]), false);
  assert.equal(lines.at(-2), "FAIL a check");
});
