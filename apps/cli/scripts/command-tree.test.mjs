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
/** @typedef {{ operations: Array<{ id: string, input: string }>, schemas: Record<string, { properties: Record<string, unknown>, required?: Array<string> }> }} Shard */

const repository = fileURLToPath(new URL("../../..", import.meta.url));
const script = fileURLToPath(new URL("command-tree.mjs", import.meta.url));
const TREE = "apps/cli/src/board/tree/tree.ts";
const LOCK = "packages/protocol/catalog/board.lock.json";

const LIST_USAGE =
  "board tasks list [--workspace <workspace-id>] [--session <session-id>] [--project <project-id>] [--in-project <project-id>] [--path <path>] [--state <state>] [--label <key=value>...] [--limit <1..100>] [--after <cursor>] [--as <agent>]";
const SHOW_USAGE =
  "board tasks show <task-id> [--limit <1..100>] [--after <cursor>] [--as <agent>]";
/** @param {string} verb */
const changeUsage = (verb) =>
  `board tasks ${verb} <task-id> --expected-revision <revision> [--as <agent>] [--command-id <id>]`;
/** @param {string} tree The tree with `--as` required in cancel and reopen. */
const withRequiredAs = (tree) =>
  ["cancel", "reopen"].reduce(
    (text, verb) =>
      text.replace(
        JSON.stringify(changeUsage(verb)),
        JSON.stringify(
          changeUsage(verb).replace("[--as <agent>]", "--as <agent>"),
        ),
      ),
    tree,
  );
const STALE = `${TREE}: a generated command-tree row does not match the catalog lock: run \`pnpm pins:write\` and commit the file.`;

/** @param {(root: string) => void} body */
const inFixture = (body) => {
  const root = mkdtempSync(join(tmpdir(), "cli-command-tree-"));
  try {
    [TREE, LOCK].forEach((path) => {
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

/** @param {string} root @param {(shard: Shard) => void} change */
const editShard = (root, change) => {
  /** @type {Shard} */
  const shard = JSON.parse(read(root, LOCK));
  change(shard);
  writeFileSync(join(root, LOCK), JSON.stringify(shard));
};

/** @param {Shard} shard @param {string} id */
const inputOf = (shard, id) => {
  const operation = shard.operations.find((each) => each.id === id);
  assert.ok(operation !== undefined, id);
  const schema = shard.schemas[operation.input];
  assert.ok(schema !== undefined, id);
  return { operation, schema };
};

/** @param {string} root @param {string} id @param {(properties: Record<string, unknown>) => void} change */
const editInput = (root, id, change) => {
  editShard(root, (shard) => {
    change(inputOf(shard, id).schema.properties);
  });
};

/** @param {string} id @param {(setting: RowSetting) => RowSetting} change @returns {ReadonlyArray<RowSetting>} */
const withSetting = (id, change) =>
  GENERATED_ROWS.map((setting) =>
    setting.operation === id ? change(setting) : setting,
  );

/** @param {string} usage @param {0 | 1} availability @param {string} operation */
const rowHead = (usage, availability, operation) =>
  `      ${JSON.stringify(usage)},\n      ${String(availability)},\n      ${JSON.stringify(operation)},\n`;

void test("renders the exact usage of board tasks list and show from the catalog", () => {
  const [list, show] = GENERATED_ROWS;
  assert.ok(list !== undefined && show !== undefined);
  const inputs = readCatalogInputs(repository, [
    list.operation,
    show.operation,
  ]);
  const listInput = inputs.get(list.operation);
  const showInput = inputs.get(show.operation);
  assert.ok(listInput !== undefined && showInput !== undefined);
  assert.equal(renderUsage(listInput, list), LIST_USAGE);
  assert.equal(renderUsage(showInput, show), SHOW_USAGE);
  const tree = readFileSync(join(repository, TREE), "utf8");
  assert.ok(tree.includes(rowHead(LIST_USAGE, 1, "board.task.list")));
  assert.ok(tree.includes(rowHead(SHOW_USAGE, 1, "board.task.show")));
});

/** The usage of board tasks cancel and reopen, rendered from the catalog. */
const renderChangeRows = () => {
  const settings = GENERATED_ROWS.filter(({ operation }) =>
    /^board\.task\.(cancel|reopen)$/u.test(operation),
  );
  const inputs = readCatalogInputs(
    repository,
    settings.map(({ operation }) => operation),
  );
  return settings.map((setting) => {
    const input = inputs.get(setting.operation);
    assert.ok(input !== undefined, setting.operation);
    return {
      operation: setting.operation,
      usage: renderUsage(input, setting),
    };
  });
};

void test("renders the exact usage of board tasks cancel and reopen from the catalog", () => {
  const tree = readFileSync(join(repository, TREE), "utf8");
  assert.deepEqual(
    renderChangeRows().map(({ operation, usage }) => {
      assert.ok(tree.includes(rowHead(usage, 1, operation)));
      return usage;
    }),
    ["cancel", "reopen"].map(changeUsage),
  );
});

void test("cancel and reopen each spell one optional --command-id that takes a value", () => {
  const rows = renderChangeRows();
  assert.equal(rows.length, 2);
  rows.forEach(({ usage }) => {
    assert.deepEqual(usage.match(/--command-id/gu), ["--command-id"], usage);
    assert.deepEqual(
      usage.match(/\[--command-id <[^\s<>]+>\]/gu),
      ["[--command-id <id>]"],
      usage,
    );
  });
});

void test("a catalog field made required re-renders cancel and reopen, and a second --write changes nothing", () => {
  inFixture((root) => {
    const original = read(root, TREE);
    editShard(root, (shard) => {
      inputOf(shard, "board.task.cancel").schema.required = [
        "as",
        "commandId",
        "expectedRevision",
        "taskId",
      ];
    });
    assert.deepEqual(sync({ mode: "--check", root }), {
      code: 1,
      stderr: [STALE],
    });
    assert.equal(read(root, TREE), original);
    assert.deepEqual(sync({ mode: "--write", root }), { code: 0, stderr: [] });
    const written = read(root, TREE);
    assert.equal(written, withRequiredAs(original));
    const modified = statSync(join(root, TREE)).mtimeMs;
    assert.deepEqual(sync({ mode: "--write", root }), { code: 0, stderr: [] });
    assert.deepEqual(sync({ mode: "--check", root }), { code: 0, stderr: [] });
    assert.equal(read(root, TREE), written);
    assert.equal(statSync(join(root, TREE)).mtimeMs, modified);
  });
});

void test("a hand-edited cancel usage fails --check, and --write restores it", () => {
  inFixture((root) => {
    const original = read(root, TREE);
    edit(root, TREE, (text) =>
      text.replace(
        JSON.stringify(changeUsage("cancel")),
        JSON.stringify(
          changeUsage("cancel").replace(" [--command-id <id>]", ""),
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
    const reordered = withSetting("board.task.show", (setting) => ({
      ...setting,
      options: ["afterCursor", "limit"],
    }));
    assert.deepEqual(sync({ mode: "--check", root, settings: reordered }), {
      code: 1,
      stderr: [STALE],
    });
    assert.equal(read(root, TREE), original);
  });
});

void test("the availability line stays as written: the generator owns only the usage", () => {
  inFixture((root) => {
    edit(root, TREE, (text) =>
      text.replace(
        rowHead(LIST_USAGE, 1, "board.task.list"),
        rowHead(LIST_USAGE, 0, "board.task.list"),
      ),
    );
    const edited = read(root, TREE);
    editInput(root, "board.task.list", (properties) => {
      properties.limit = {
        anyOf: [{ maximum: 50, minimum: 1, type: "integer" }, { type: "null" }],
      };
    });
    assert.deepEqual(sync({ mode: "--check", root }), {
      code: 1,
      stderr: [STALE],
    });
    assert.deepEqual(sync({ mode: "--write", root }), { code: 0, stderr: [] });
    assert.equal(
      read(root, TREE),
      edited.replace(
        JSON.stringify(LIST_USAGE),
        JSON.stringify(LIST_USAGE.replace("<1..100>", "<1..50>")),
      ),
    );
  });
});

/**
 * Inputs the generator must refuse: each fails --check and --write with
 * one exact message and leaves the tree unchanged.
 * @type {ReadonlyArray<{ readonly change?: (root: string) => void, readonly message: string, readonly name: string, readonly settings?: ReadonlyArray<RowSetting> }>}
 */
const REFUSED = [
  {
    message:
      'board.task.list: the values ["states"] name no option; remove them from apps/cli/scripts/command-tree.mjs',
    name: "a value setting that names no option",
    settings: withSetting("board.task.list", (setting) => ({
      ...setting,
      values: { states: "<state>" },
    })),
  },
  {
    change: (root) => {
      editShard(root, (shard) => {
        const { schema } = inputOf(shard, "board.task.show");
        schema.required = (schema.required ?? []).filter(
          (field) => field !== "taskId",
        );
      });
    },
    message:
      'board.task.show: the catalog makes ["taskId"] optional, so it cannot be a positional; make it an option in apps/cli/scripts/command-tree.mjs',
    name: "a positional the catalog makes optional",
  },
  {
    message:
      "board.task.show: expected one setting and one catalog lock entry, found 2 and 1",
    name: "two settings for one operation",
    settings: [...GENERATED_ROWS, ...GENERATED_ROWS.slice(1)],
  },
  {
    change: (root) => {
      editInput(root, "board.task.list", (properties) => {
        properties.limit = { $ref: "#/schemas/Missing" };
      });
    },
    message: "board.task.list: #/schemas/Missing names no schema in the lock",
    name: "a dangling schema reference",
  },
  {
    change: (root) => {
      editShard(root, (shard) => {
        shard.schemas.Loop = /** @type {never} */ ({ $ref: "#/schemas/Loop" });
        inputOf(shard, "board.task.list").schema.properties.limit = {
          $ref: "#/schemas/Loop",
        };
      });
    },
    message: "board.task.list: #/schemas/Loop refers back to itself",
    name: "a cyclic schema reference",
  },
  {
    change: (root) => {
      editShard(root, (shard) => {
        inputOf(shard, "board.task.show").operation.input = "Gone";
      });
    },
    message: "board.task.show: #/schemas/Gone names no schema in the lock",
    name: "a missing input schema",
  },
  {
    change: (root) => {
      editShard(root, (shard) => {
        const { operation } = inputOf(shard, "board.task.show");
        shard.schemas[operation.input] = /** @type {never} */ ({
          type: "object",
        });
      });
    },
    message: "board.task.show: the input schema has no properties",
    name: "an input schema without properties",
  },
  {
    change: (root) => {
      editShard(root, (shard) => {
        shard.operations = shard.operations.filter(
          ({ id }) => id !== "board.task.list",
        );
      });
    },
    message:
      "board.task.list: expected one setting and one catalog lock entry, found 1 and 0",
    name: "an operation missing from the catalog lock",
  },
  ...["", "<>"].map((placeholder) => ({
    message:
      'board.task.cancel: the filled ["commandId"] need a placeholder of the form <name>; fix it in apps/cli/scripts/command-tree.mjs',
    name: `a filled field with the valueless placeholder ${JSON.stringify(placeholder)}`,
    settings: withSetting("board.task.cancel", (setting) => ({
      ...setting,
      filled: { commandId: placeholder },
    })),
  })),
  ...[
    { flag: "--command-id", token: "[--command-id <id>]" },
    { flag: "--command-id", token: "[--command-id ]" },
    { flag: "--as", token: "[--as <agent>]" },
  ].map(({ flag, token }) => ({
    message: `board.task.cancel: the usage spells ["${flag}"] twice; read each option from one setting in apps/cli/scripts/command-tree.mjs`,
    name: `a local option ${token} that repeats ${flag}`,
    settings: withSetting("board.task.cancel", (setting) => ({
      ...setting,
      local: [token],
    })),
  })),
  {
    message:
      'board.task.reopen: the CLI settings name ["taskId","expectedRevision","as","commandId","commandId"] but the catalog input has ["as","commandId","expectedRevision","taskId"]; give every input field one setting in apps/cli/scripts/command-tree.mjs',
    name: "a filled field that is also an option",
    settings: withSetting("board.task.reopen", (setting) => ({
      ...setting,
      options: [...setting.options, "commandId"],
    })),
  },
  {
    change: (root) => {
      editInput(root, "board.task.cancel", (properties) => {
        delete properties.commandId;
      });
    },
    message:
      'board.task.cancel: the CLI settings name ["taskId","expectedRevision","as","commandId"] but the catalog input has ["as","expectedRevision","taskId"]; give every input field one setting in apps/cli/scripts/command-tree.mjs',
    name: "a filled field the catalog drops",
  },
  {
    change: (root) => {
      edit(root, TREE, (text) =>
        text.replace(
          rowHead(changeUsage("cancel"), 1, "board.task.cancel"),
          `      ${JSON.stringify(changeUsage("cancel"))},\n      true,\n      "board.task.cancel",\n`,
        ),
      );
    },
    message:
      "board.task.cancel: the row does not start with a usage and an availability",
    name: "a corrupt availability line",
  },
  {
    change: (root) => {
      edit(root, TREE, (text) =>
        text.replace(
          '      "board.task.renew",\n',
          '      "board.task.reopen",\n',
        ),
      );
    },
    message: "board.task.reopen: expected one tree row with that operation",
    name: "two tree rows for one operation",
  },
];

REFUSED.forEach(({ change, message, name, settings }) => {
  void test(`${name} fails both modes and writes nothing`, () => {
    inFixture((root) => {
      change?.(root);
      const original = read(root, TREE);
      ["--check", "--write"].forEach((mode) => {
        assert.deepEqual(
          sync({
            mode: /** @type {"--check" | "--write"} */ (mode),
            root,
            settings,
          }),
          { code: 1, stderr: [`command-tree: ${message}`] },
        );
      });
      assert.equal(read(root, TREE), original);
    });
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
