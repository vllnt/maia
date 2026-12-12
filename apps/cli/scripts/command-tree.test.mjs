import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import console from "node:console";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  GENERATED_ROWS,
  readCatalogInputs,
  renderUsage,
  syncCommandTree,
} from "./command-tree.mjs";

/** @typedef {import("./command-tree.mjs").RowSetting} RowSetting */
/** @typedef {{ operations: Array<{ id: string, input: string }>, schemas: Record<string, { properties: Record<string, unknown> }> }} Shard */

const repository = fileURLToPath(new URL("../../..", import.meta.url));
const script = fileURLToPath(new URL("command-tree.mjs", import.meta.url));
const TREE = "apps/cli/src/board/tree/tree.ts";
const LOCK = "packages/protocol/catalog/board.lock.json";
const LIST = "packages/protocol/src/board/operations/task/list.ts";
const SHOW = "packages/protocol/src/board/operations/task/show.ts";

const LIST_USAGE =
  "board tasks list [--workspace <workspace-id>] [--session <session-id>] [--project <project-id>] [--in-project <project-id>] [--path <path>] [--state <state>] [--label <key=value>...] [--limit <1..100>] [--after <cursor>] [--as <agent>]";
const SHOW_USAGE =
  "board tasks show <task-id> [--limit <1..100>] [--after <cursor>] [--as <agent>]";
const STALE = `${TREE}: a generated command-tree row does not match the catalog lock: run \`pnpm pins:write\` and commit the file.`;

/** @param {(root: string) => void} body */
const inFixture = (body) => {
  const root = mkdtempSync(join(tmpdir(), "cli-command-tree-"));
  try {
    [TREE, LOCK, LIST, SHOW].forEach((path) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      cpSync(join(repository, path), join(root, path));
    });
    body(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root @param {string} path */
const read = (root, path) => readFileSync(join(root, path), "utf8");

/** @param {string} root @param {string} path @param {(text: string) => string} change */
const edit = (root, path, change) => {
  const before = read(root, path);
  const after = change(before);
  assert.notEqual(after, before, `${path}: the edit changed nothing`);
  writeFileSync(join(root, path), after);
};

/**
 * Runs the sync and returns its exit code and the lines it printed to stderr.
 * @param {{ readonly mode: "--check" | "--write", readonly root: string, readonly settings?: ReadonlyArray<RowSetting> }} input
 */
const sync = (input) => {
  /** @type {Array<string>} */
  const lines = [];
  const original = console.error;
  console.error = (/** @type {unknown} */ line) => {
    lines.push(String(line));
  };
  try {
    return { code: syncCommandTree(input), stderr: lines };
  } finally {
    console.error = original;
  }
};

/** @param {string} root @param {string} id @param {(properties: Record<string, unknown>) => void} change */
const editInput = (root, id, change) => {
  /** @type {Shard} */
  const shard = JSON.parse(read(root, LOCK));
  const operation = shard.operations.find((each) => each.id === id);
  assert.ok(operation !== undefined, id);
  const schema = shard.schemas[operation.input];
  assert.ok(schema !== undefined, id);
  change(schema.properties);
  writeFileSync(join(root, LOCK), JSON.stringify(shard));
};

/** @param {string} usage @param {0 | 1} availability @param {string} operation */
const rowHead = (usage, availability, operation) =>
  `      ${JSON.stringify(usage)},\n      ${String(availability)},\n      ${JSON.stringify(operation)},\n`;

void test("renders the exact usage of board tasks list and show from the catalog", () => {
  const inputs = readCatalogInputs(repository);
  const [list, show] = GENERATED_ROWS;
  assert.ok(list !== undefined && show !== undefined);
  const listInput = inputs.get(list.operation);
  const showInput = inputs.get(show.operation);
  assert.ok(listInput !== undefined && showInput !== undefined);
  assert.equal(renderUsage(listInput, list), LIST_USAGE);
  assert.equal(renderUsage(showInput, show), SHOW_USAGE);
  const tree = readFileSync(join(repository, TREE), "utf8");
  assert.ok(tree.includes(rowHead(LIST_USAGE, 1, "board.task.list")));
  assert.ok(tree.includes(rowHead(SHOW_USAGE, 1, "board.task.show")));
});

void test("--check passes on the repository and writes nothing", () => {
  const before = readFileSync(join(repository, TREE));
  const run = spawnSync(process.execPath, [script, "--check"], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "");
  assert.deepEqual(readFileSync(join(repository, TREE)), before);
});

void test("a mode other than --check or --write prints the usage and exits 1", () => {
  const run = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "Usage: command-tree.mjs --check | --write\n");
});

void test("a narrowed catalog bound fails --check without writing, and --write fixes that row once", () => {
  inFixture((root) => {
    const original = read(root, TREE);
    editInput(root, "board.task.show", (properties) => {
      properties.limit = {
        anyOf: [{ maximum: 50, minimum: 1, type: "integer" }, { type: "null" }],
      };
    });
    assert.deepEqual(sync({ mode: "--check", root }), {
      code: 1,
      stderr: [STALE],
    });
    assert.equal(read(root, TREE), original);

    assert.deepEqual(sync({ mode: "--write", root }), { code: 0, stderr: [] });
    const written = read(root, TREE);
    assert.equal(
      written,
      original.replace(
        JSON.stringify(SHOW_USAGE),
        JSON.stringify(SHOW_USAGE.replace("<1..100>", "<1..50>")),
      ),
    );
    assert.deepEqual(sync({ mode: "--check", root }), { code: 0, stderr: [] });

    const modified = statSync(join(root, TREE)).mtimeMs;
    assert.deepEqual(sync({ mode: "--write", root }), { code: 0, stderr: [] });
    assert.equal(read(root, TREE), written);
    assert.equal(statSync(join(root, TREE)).mtimeMs, modified);
  });
});

void test("a catalog field without a CLI setting fails both modes and writes nothing", () => {
  inFixture((root) => {
    const original = read(root, TREE);
    editInput(root, "board.task.list", (properties) => {
      properties.ownerId = {
        anyOf: [{ minLength: 1, type: "string" }, { type: "null" }],
      };
    });
    const message =
      'command-tree: board.task.list: the CLI settings name ["workspaceId","sessionId","projectId","inProjectId","path","state","labels","limit","afterCursor"] but the catalog input has ["afterCursor","inProjectId","labels","limit","path","projectId","sessionId","state","workspaceId","ownerId"]; give every input field one setting in apps/cli/scripts/command-tree.mjs';
    assert.deepEqual(sync({ mode: "--check", root }), {
      code: 1,
      stderr: [message],
    });
    assert.deepEqual(sync({ mode: "--write", root }), {
      code: 1,
      stderr: [message],
    });
    assert.equal(read(root, TREE), original);
  });
});

void test("a hand-edited usage fails --check, and --write restores the generated row", () => {
  inFixture((root) => {
    const original = read(root, TREE);
    edit(root, TREE, (text) =>
      text.replace(
        JSON.stringify(LIST_USAGE),
        JSON.stringify(LIST_USAGE.replace(" [--as <agent>]", "")),
      ),
    );
    const edited = read(root, TREE);
    assert.deepEqual(sync({ mode: "--check", root }), {
      code: 1,
      stderr: [STALE],
    });
    assert.equal(read(root, TREE), edited);
    assert.deepEqual(sync({ mode: "--write", root }), { code: 0, stderr: [] });
    assert.equal(read(root, TREE), original);
  });
});

void test("a reordered row fails --check, and --write restores the order of the settings", () => {
  inFixture((root) => {
    const original = read(root, TREE);
    edit(root, TREE, (text) =>
      text.replace(
        JSON.stringify(SHOW_USAGE),
        JSON.stringify(
          SHOW_USAGE.replace(
            "[--limit <1..100>] [--after <cursor>]",
            "[--after <cursor>] [--limit <1..100>]",
          ),
        ),
      ),
    );
    assert.deepEqual(sync({ mode: "--check", root }), {
      code: 1,
      stderr: [STALE],
    });
    assert.deepEqual(sync({ mode: "--write", root }), { code: 0, stderr: [] });
    assert.equal(read(root, TREE), original);
  });
});

void test("a reordered setting makes the committed row stale", () => {
  inFixture((root) => {
    const original = read(root, TREE);
    /** @type {ReadonlyArray<RowSetting>} */
    const reordered = GENERATED_ROWS.map((setting) =>
      setting.operation === "board.task.show"
        ? { ...setting, options: ["afterCursor", "limit"] }
        : setting,
    );
    assert.deepEqual(sync({ mode: "--check", root, settings: reordered }), {
      code: 1,
      stderr: [STALE],
    });
    assert.equal(read(root, TREE), original);
  });
});

void test("availability follows releaseQualified in the operation's descriptor", () => {
  inFixture((root) => {
    edit(root, LIST, (text) =>
      text.replace("releaseQualified: false,", "releaseQualified: true,"),
    );
    assert.deepEqual(sync({ mode: "--check", root }), {
      code: 1,
      stderr: [STALE],
    });
    assert.deepEqual(sync({ mode: "--write", root }), { code: 0, stderr: [] });
    assert.ok(
      read(root, TREE).includes(rowHead(LIST_USAGE, 0, "board.task.list")),
    );
  });
});

void test("rows the settings do not name stay as written", () => {
  inFixture((root) => {
    edit(root, TREE, (text) =>
      text.replace(
        "Start a thread under a path; it is not a task.",
        "A hand-written summary.",
      ),
    );
    const edited = read(root, TREE);
    assert.deepEqual(sync({ mode: "--check", root }), { code: 0, stderr: [] });
    assert.deepEqual(sync({ mode: "--write", root }), { code: 0, stderr: [] });
    assert.equal(read(root, TREE), edited);
  });
});
