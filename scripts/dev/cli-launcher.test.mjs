import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";

import {
  CLI_LAUNCHER_SHIM_MARKER,
  cliNeedsRebuild,
  cliPathAdvice,
  DEVELOPMENT_ROOT_VARIABLE,
  installDevelopmentCli,
  isDevelopmentShim,
  newestCliSourceTime,
  resolveDevelopmentRoot,
} from "./cli-launcher.mjs";

const DIST_ENTRYPOINTS = [
  "apps/cli/dist/development/cli.js",
  "packages/agent/dist/index.js",
  "packages/protocol/dist/index.js",
  "packages/sdk/dist/index.js",
];

/** @param {string} root */
const writeSourceTree = (root) => {
  const file = join(root, "apps/cli/src/index.ts");
  mkdirSync(join(root, "apps/cli/src"), { recursive: true });
  writeFileSync(file, "export {}\n");
  return file;
};

/** @param {string} root @param {Date} modified */
const writeArtifacts = (root, modified) => {
  DIST_ENTRYPOINTS.forEach((relative) => {
    const path = join(root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "export {}\n");
    utimesSync(path, modified, modified);
  });
};

void test("rebuilds when the CLI artifact is missing", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-cli-missing-"));
  try {
    writeSourceTree(root);
    assert.equal(cliNeedsRebuild(root), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rebuilds when source is newer than the artifact", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-cli-stale-"));
  try {
    const source = writeSourceTree(root);
    const older = new Date("2020-01-01T00:00:00Z");
    const newer = new Date("2024-01-01T00:00:00Z");
    writeArtifacts(root, older);
    utimesSync(source, newer, newer);
    assert.equal(newestCliSourceTime(root) > older.getTime(), true);
    assert.equal(cliNeedsRebuild(root), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("skips rebuild when the artifact is current", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-cli-current-"));
  try {
    const source = writeSourceTree(root);
    const older = new Date("2020-01-01T00:00:00Z");
    const newer = new Date("2024-01-01T00:00:00Z");
    utimesSync(source, older, older);
    writeArtifacts(root, newer);
    assert.equal(cliNeedsRebuild(root), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("installs a Maia shim and backs up a foreign maia binary", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-cli-install-"));
  try {
    const binDirectory = join(root, "bin");
    mkdirSync(binDirectory);
    const binPath = join(binDirectory, "maia");
    writeFileSync(binPath, "#!/bin/sh\nexec /tmp/hermes\n");
    chmodSync(binPath, 0o755);
    const installed = installDevelopmentCli({
      binDirectory,
      nodePath: "/usr/bin/node",
      root,
    });
    assert.equal(installed, binPath);
    assert.equal(isDevelopmentShim(binPath), true);
    assert.match(
      readFileSync(binPath, "utf8"),
      new RegExp(CLI_LAUNCHER_SHIM_MARKER),
    );
    assert.match(readFileSync(`${binPath}.pre-maiaos`, "utf8"), /hermes/);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("does not back up an existing Maia development shim", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-cli-reinstall-"));
  try {
    const binDirectory = join(root, "bin");
    const first = installDevelopmentCli({
      binDirectory,
      nodePath: "/usr/bin/node",
      root,
    });
    installDevelopmentCli({
      binDirectory,
      nodePath: "/usr/bin/node",
      root,
    });
    assert.equal(isDevelopmentShim(first), true);
    assert.equal(existsSync(`${first}.pre-maiaos`), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("tells how to put the shim directory on PATH only when it is missing", () => {
  const binDirectory = "/home/maia/.local/bin";
  assert.equal(
    cliPathAdvice({
      binDirectory,
      pathValue: ["/usr/bin", "/home/maia/.local/bin/", "/bin"].join(delimiter),
    }),
    undefined,
  );
  assert.equal(
    cliPathAdvice({
      binDirectory,
      pathValue: ["/usr/bin", "/bin"].join(delimiter),
    }),
    '/home/maia/.local/bin is not on PATH: add export PATH="/home/maia/.local/bin:$PATH" to your shell profile, then open a new shell.',
  );
  assert.match(
    cliPathAdvice({ binDirectory, pathValue: undefined }) ?? "",
    /is not on PATH/u,
  );
});

/** @param {string} root @param {string} [name] */
const writeCheckout = (root, name = "maia-os") => {
  mkdirSync(join(root, "scripts/dev"), { recursive: true });
  writeFileSync(join(root, "scripts/dev/maia.mjs"), "\n");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name }));
};

void test("resolves the innermost checkout around the working directory", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-cli-resolve-"));
  try {
    const main = join(root, "maiaos");
    const worktree = join(main, ".claude/worktrees/feature");
    const installed = join(root, "installed");
    writeCheckout(main);
    writeCheckout(worktree);
    writeCheckout(installed);
    mkdirSync(join(worktree, "apps/cli"), { recursive: true });
    const resolveFrom = (/** @type {string} */ cwd) =>
      resolveDevelopmentRoot({
        cwd,
        environment: {},
        installedRoot: installed,
      });
    assert.equal(resolveFrom(join(worktree, "apps/cli")), worktree);
    assert.equal(resolveFrom(join(main, ".claude")), main);
    assert.equal(resolveFrom(root), installed);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("MAIA_DEV_ROOT selects a checkout and must be one", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-cli-override-"));
  try {
    const chosen = join(root, "chosen");
    const other = join(root, "other");
    writeCheckout(chosen);
    writeCheckout(other, "not-maia");
    const resolveWith = (/** @type {string} */ override) =>
      resolveDevelopmentRoot({
        cwd: root,
        environment: Object.fromEntries([
          [DEVELOPMENT_ROOT_VARIABLE, override],
        ]),
        installedRoot: root,
      });
    assert.equal(resolveWith(chosen), chosen);
    assert.throws(() => resolveWith(other), /not a Maia OS checkout/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
