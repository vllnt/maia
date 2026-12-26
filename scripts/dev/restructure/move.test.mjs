import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";
import { checkPathReferences } from "../../quality/gate-checks/path-references.mjs";

import {
  applyRestructure,
  restructure,
  runMove,
  textReader,
  trackedFiles,
} from "./move.mjs";

/** @param {Readonly<Record<string, string>>} tree */
const fixtureRepository = (tree) => {
  const root = mkdtempSync(join(tmpdir(), "restructure-"));
  initializeFixtureRepository(root);
  Object.entries(tree).forEach(([file, text]) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  });
  runIsolatedGit({ arguments: ["add", "-A"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "fixture"],
    cwd: root,
  });
  return root;
};

const plan = {
  moves: [
    {
      from: "services/node/src/pairing",
      to: "services/node/src/nodes/pairing",
    },
    {
      from: "services/node/src/pairing/pairing-store.ts",
      to: "services/node/src/nodes/pairing/records.ts",
    },
  ],
};

const fixture = {
  ".github/workflows/ci.yml": "paths: ['services/node/src/pairing/**']\n",
  ".gitleaks.toml": "paths = ['''^services/node/src/pairing/store\\.ts$''']\n",
  "CHANGELOG.md": "- Moved services/node/src/pairing/store.ts.\n",
  "scripts/quality/dependency-graph.baseline.json":
    '["services/node/src/pairing/pairing-store.ts"]\n',
  "services/node/package.json":
    '{ "scripts": { "pair": "vitest run src/pairing" } }\n',
  "services/node/src/pairing/pairing-store.ts":
    'export const store = "store";\n',
  "services/node/src/pairing/store.ts":
    'export { store } from "./pairing-store.js";\n',
  "services/node/src/session/run.ts":
    'import { store } from "../pairing/store.js";\nexport const run = store;\n',
};

/**
 * Applies the plan to a fixture repository, then hands its root and a reader
 * to `check`.
 * @param {(root: string, read: (file: string) => string) => void} check
 */
const afterMove = (check) => {
  const root = fixtureRepository(fixture);
  try {
    const result = restructure({
      files: trackedFiles(root),
      plan,
      read: textReader(root),
    });
    assert.deepEqual([...result.errors, ...result.unresolved], []);
    applyRestructure(root, result);
    check(root, (file) => readFileSync(join(root, file), "utf8"));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("a move rewrites imports, configuration and baselines, and keeps the changelog", () => {
  afterMove((_root, read) => {
    assert.equal(
      read("services/node/src/nodes/pairing/store.ts"),
      'export { store } from "./records.js";\n',
    );
    assert.equal(
      read("services/node/src/session/run.ts"),
      'import { store } from "../nodes/pairing/store.js";\nexport const run = store;\n',
    );
    assert.equal(
      read("services/node/package.json"),
      '{ "scripts": { "pair": "vitest run src/nodes/pairing" } }\n',
    );
    assert.equal(
      read(".github/workflows/ci.yml"),
      "paths: ['services/node/src/nodes/pairing/**']\n",
    );
    assert.equal(
      read("scripts/quality/dependency-graph.baseline.json"),
      '["services/node/src/nodes/pairing/records.ts"]\n',
    );
    assert.equal(read("CHANGELOG.md"), fixture["CHANGELOG.md"]);
    assert.equal(
      read(".gitleaks.toml"),
      "paths = ['''^services/node/src/pairing/store\\.ts$''', '''^services/node/src/nodes/pairing/store\\.ts$''']\n",
    );
  });
});

void test("a move stages renames, removes the emptied folder and leaves every path reference valid", () => {
  afterMove((root, read) => {
    assert.ok(!existsSync(join(root, "services/node/src/pairing")));
    assert.match(
      runIsolatedGit({ arguments: ["status", "--porcelain", "-M"], cwd: root }),
      /^R {2}services\/node\/src\/pairing\/pairing-store\.ts -> services\/node\/src\/nodes\/pairing\/records\.ts$/mu,
    );
    assert.deepEqual(
      checkPathReferences({ files: trackedFiles(root), read }),
      [],
    );
  });
});

/**
 * Runs `check` on a fixture repository and removes it afterwards.
 * @param {Readonly<Record<string, string>>} tree @param {(root: string) => void} check
 */
const inFixture = (tree, check) => {
  const root = fixtureRepository(tree);
  try {
    check(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root @param {import("./plan.mjs").Plan} movePlan */
const moveIn = (root, movePlan) => {
  const result = restructure({
    files: trackedFiles(root),
    plan: movePlan,
    read: textReader(root),
  });
  assert.deepEqual([...result.errors, ...result.unresolved], []);
  applyRestructure(root, result);
};

void test("a conflicting plan writes nothing", () => {
  inFixture(
    { "services/node/src/a.ts": "", "services/node/src/b.ts": "" },
    (root) => {
      const result = restructure({
        files: trackedFiles(root),
        plan: {
          moves: [
            { from: "services/node/src/a.ts", to: "services/node/src/b.ts" },
          ],
        },
        read: textReader(root),
      });
      assert.deepEqual(result.errors, [
        "services/node/src/a.ts would overwrite services/node/src/b.ts, which stays",
      ]);
      assert.equal(result.edits.size, 0);
    },
  );
});

void test("a swap and a chain of moves lose no file", () => {
  inFixture(
    { "src/a.ts": "a\n", "src/b.ts": "b\n", "src/c.ts": "c\n" },
    (root) => {
      moveIn(root, {
        moves: [
          { from: "src/a.ts", to: "src/b.ts" },
          { from: "src/b.ts", to: "src/a.ts" },
          { from: "src/c.ts", to: "src/d.ts" },
        ],
      });
      /** @param {string} file */
      const read = (file) => readFileSync(join(root, file), "utf8");
      assert.deepEqual(
        [read("src/a.ts"), read("src/b.ts"), read("src/d.ts")],
        ["b\n", "a\n", "c\n"],
      );
      assert.ok(!existsSync(join(root, ".restructure-staging")));
    },
  );
});

void test("an untracked file where a file moves to stops the move before it starts", () => {
  inFixture({ "src/a.ts": "a\n" }, (root) => {
    writeFileSync(join(root, "src/b.ts"), "untracked\n");
    const result = restructure({
      files: trackedFiles(root),
      plan: { moves: [{ from: "src/a.ts", to: "src/b.ts" }] },
      read: textReader(root),
    });
    assert.throws(() => {
      applyRestructure(root, result);
    }, /^Error: Nothing moved: src\/b\.ts already exists; move it aside first\.$/u);
    assert.equal(readFileSync(join(root, "src/a.ts"), "utf8"), "a\n");
  });
});

void test("the path map is written only when nothing stops the move", () => {
  inFixture(
    {
      "services/node/src/a.ts": 'import "./gone.js";\n',
      "services/node/src/b.ts": "",
    },
    (root) => {
      const planFile = join(root, "plan.json");
      const mapFile = join(root, "map.json");
      /** @param {string} file */
      const planOf = (file) =>
        JSON.stringify({
          moves: [
            {
              from: `services/node/src/${file}`,
              to: `services/node/src/x/${file}`,
            },
          ],
        });
      writeFileSync(planFile, planOf("a.ts"));
      assert.equal(runMove({ map: mapFile, planFile, root }), false);
      assert.ok(!existsSync(mapFile));
      writeFileSync(planFile, planOf("b.ts"));
      assert.equal(runMove({ map: mapFile, planFile, root }), true);
      assert.deepEqual(JSON.parse(readFileSync(mapFile, "utf8")), [
        ["services/node/src/b.ts", "services/node/src/x/b.ts"],
      ]);
    },
  );
});

void test("a move and its inverse restore every file byte for byte, but the allow-list keeps both paths", () => {
  inFixture(fixture, (root) => {
    moveIn(root, plan);
    moveIn(root, {
      moves: plan.moves.map(({ from, to }) => ({ from: to, to: from })),
    });
    const files = trackedFiles(root);
    assert.deepEqual(files.toSorted(), Object.keys(fixture).toSorted());
    Object.entries(fixture)
      .filter(([file]) => file !== ".gitleaks.toml")
      .forEach(([file, text]) => {
        assert.equal(readFileSync(join(root, file), "utf8"), text, file);
      });
  });
});
