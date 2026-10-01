import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { repositoryRoot } from "./environment.mjs";
import {
  assertWorktreeName,
  createProfileName,
  developmentProfilePattern,
  ensureMaiaHome,
  isolatedEnvironment,
  isolatedMaiaHome,
  isolationPath,
  nodeBackedCommands,
  nodeState,
  profileDirectories,
  readIsolation,
  withDevelopmentProfile,
  writeIsolation,
} from "./isolation.mjs";

const profile = "dev-alpha-0a1b2c";

void test("names a fresh dev profile per worktree and rejects unsafe names", () => {
  assert.equal(
    createProfileName("alpha", () => "0a1b2c"),
    "dev-alpha-0a1b2c",
  );
  assert.match(createProfileName("alpha"), developmentProfilePattern);
  assert.notEqual(createProfileName("alpha"), createProfileName("alpha"));
  ["", "Alpha", "-a", "a/b", "a".repeat(41), "default"].forEach((name) => {
    if (name === "default") {
      assert.doesNotMatch(name, developmentProfilePattern);
      return;
    }
    assert.throws(() => assertWorktreeName(name), /Invalid worktree name/u);
  });
});

/**
 * A directory laid out like a linked worktree: a `.git` file naming a
 * relative administrative directory.
 */
const createLinkedWorktree = () => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-isolation-"));
  const root = join(sandbox, "worktree");
  mkdirSync(join(sandbox, "admin"), { recursive: true });
  mkdirSync(root);
  writeFileSync(join(root, ".git"), "gitdir: ../admin\n");
  return { root, sandbox };
};

void test("keeps the isolation beside the worktree's Git metadata", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    assert.equal(readIsolation(root), undefined);
    const written = writeIsolation(root, { name: "alpha", profile });
    assert.equal(
      isolationPath(root),
      join(sandbox, "admin", "maia-dev-isolation.json"),
    );
    assert.equal(written.maiaHome, isolatedMaiaHome(root));
    rmSync(join(root, ".cache"), { force: true, recursive: true });
    assert.deepEqual(readIsolation(root), written, "survives a cleaned .cache");
    assert.equal(
      statSync(ensureMaiaHome(written).maiaHome).mode & 0o777,
      0o700,
    );
    const base = { ["PATH"]: "/bin" };
    assert.deepEqual(isolatedEnvironment(written, base), {
      ...base,
      ["MAIA_HOME"]: isolatedMaiaHome(root),
    });
    assert.deepEqual(isolatedEnvironment(undefined, base), base);
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("rejects a foreign MAIA_HOME, the default profile and main checkouts", () => {
  const { root, sandbox } = createLinkedWorktree();
  try {
    const written = writeIsolation(root, { name: "alpha", profile });
    const path = String(isolationPath(root));
    writeFileSync(
      path,
      JSON.stringify({ ...written, maiaHome: join(tmpdir(), "x") }),
    );
    assert.throws(() => readIsolation(root), /is invalid/u);
    writeFileSync(path, JSON.stringify({ ...written, profile: "default" }));
    assert.throws(() => readIsolation(root), /is invalid/u);
    const main = join(sandbox, "main");
    mkdirSync(join(main, ".git"), { recursive: true });
    assert.equal(isolationPath(main), undefined);
    assert.equal(readIsolation(main), undefined);
    assert.throws(
      () => writeIsolation(main, { name: "alpha", profile }),
      /not a linked Git worktree/u,
    );
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("adds the dev profile to Node-backed commands only", () => {
  assert.deepEqual(withDevelopmentProfile(["status"], profile), [
    "--profile",
    profile,
    "status",
  ]);
  assert.deepEqual(
    withDevelopmentProfile(["--json", "session", "list"], profile),
    ["--profile", profile, "--json", "session", "list"],
  );
  [
    ["--profile", "other", "status"],
    ["help"],
    ["agent", "--print", "status"],
    ["--version"],
    [],
  ].forEach((arguments_) => {
    assert.deepEqual(withDevelopmentProfile(arguments_, profile), arguments_);
  });
});

void test("knows the same Node-backed commands as the CLI", () => {
  const source = readFileSync(
    join(repositoryRoot, "apps/cli/src/cli/cli.ts"),
    "utf8",
  );
  const declaration = /NODE_BACKED_COMMANDS = new Set\(\[([^\]]*)\]\)/u.exec(
    source,
  );
  assert.ok(declaration?.[1], "NODE_BACKED_COMMANDS is missing from the CLI");
  const names = [...declaration[1].matchAll(/"([a-z-]+)"/gu)].map(
    (match) => match[1],
  );
  assert.deepEqual([...nodeBackedCommands].toSorted(), names.toSorted());
});

/**
 * The protocol's own location resolver, loaded from its TypeScript source
 * (Node strips the types).
 * @returns {Promise<(input: { profile: string }) => unknown>}
 */
const protocolLocationResolver = async () => {
  const module = /** @type {unknown} */ (
    await import(
      pathToFileURL(
        join(
          repositoryRoot,
          "packages/protocol/src/local-node/profile-location.ts",
        ),
      ).href
    )
  );
  const resolver =
    typeof module === "object" && module !== null
      ? /** @type {unknown} */ (
          Reflect.get(module, "resolveCurrentLocalNodeProfileLocation")
        )
      : undefined;
  assert.ok(typeof resolver === "function");
  return (input) =>
    /** @type {unknown} */ (Reflect.apply(resolver, undefined, [input]));
};

void test("derives the profile hash and runtime directory like the protocol", async () => {
  const resolveLocation = await protocolLocationResolver();
  const expected = resolveLocation({ profile });
  assert.ok(typeof expected === "object" && expected !== null);
  const directories = profileDirectories(profile, process.env);
  assert.equal(directories.hash, Reflect.get(expected, "profileHash"));
  assert.equal(directories.runtime, Reflect.get(expected, "runtimeDirectory"));
});

void test("derives the state directories like the Node", () => {
  const nodePaths = readFileSync(
    join(repositoryRoot, "services/node/src/runtime/profile-paths.ts"),
    "utf8",
  );
  assert.match(
    nodePaths,
    /join\(homedir\(\), "Library", "Application Support", "Maia", "state"\)/u,
  );
  assert.match(nodePaths, /join\(stateRoot, "maia", "state"\)/u);
  assert.match(nodePaths, /join\(persistent\.state, location\.profileHash\)/u);
});

void test("reads whether the profile's Node runs from its runtime directory", () => {
  const runtime = mkdtempSync(join(tmpdir(), "maia-node-state-"));
  try {
    assert.deepEqual(nodeState(join(runtime, "missing")), { state: "stopped" });
    const descriptor = join(runtime, "connection.json");
    writeFileSync(descriptor, JSON.stringify({ pid: process.pid }));
    assert.deepEqual(nodeState(runtime), {
      pid: process.pid,
      state: "running",
    });
    const exited = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFileSync(descriptor, JSON.stringify({ pid: exited }));
    assert.deepEqual(nodeState(runtime), { state: "stopped" });
    mkdirSync(join(runtime, "instance.lock"));
    assert.deepEqual(nodeState(runtime), { state: "unknown" });
    writeFileSync(descriptor, "not json");
    assert.deepEqual(nodeState(runtime), { state: "unknown" });
  } finally {
    rmSync(runtime, { force: true, recursive: true });
  }
});
