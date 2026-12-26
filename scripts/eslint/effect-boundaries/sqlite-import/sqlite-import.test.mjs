import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { ESLint } from "eslint";

import {
  baselinePath,
  checkRulesetBaseline,
} from "../../source-organization/index.mjs";
import {
  effectBoundariesRuleset,
  makeEffectBoundaries,
} from "../plugin/index.mjs";
import { effectBoundariesPolicy } from "../policy/index.mjs";
import { messagesOf, reportsOf } from "../testing/fixture.mjs";

import { sqliteImport, sqliteTypeImport } from "./sqlite-import.mjs";

const valueRule = "maia-effect/sqlite-import";
const typeRule = "maia-effect/sqlite-type-import";
const nodeFile = "services/node/src/orders/reader.ts";
const oldFile = "services/node/src/orders/old.ts";
const importer = `import type { DatabaseSync } from "node:sqlite";
export const close = (database: DatabaseSync): void => {
  database.close();
};
`;
/** Plain JavaScript: the ESLint fixture has no TypeScript parser. */
const valueImporter = `import { DatabaseSync } from "node:sqlite";
export const open = (path) => new DatabaseSync(path);
`;
const clean = `export const close = (database: { close: () => void }): void => {
  database.close();
};
`;

/** @param {string} text */
const valueLoads = (text) => reportsOf(sqliteImport, nodeFile, text);
/** @param {string} text */
const typeLoads = (text) => reportsOf(sqliteTypeImport, nodeFile, text);

void test("reports static imports and re-exports by what they load", () => {
  const text = `import type { DatabaseSync } from "node:sqlite";
import { constants } from "node:sqlite";
import type * as NodeSqlite from "node:sqlite";
export type { StatementSync } from "node:sqlite";
import { type SQLInputValue } from "node:sqlite";
import "node:sqlite";
export * from "node:sqlite";
type Module = typeof import("node:sqlite");
import sqlite = require("node:sqlite");
`;
  assert.deepEqual(valueLoads(text), [
    "directImport@2",
    "directImport@6",
    "directImport@7",
    "directImport@9",
  ]);
  assert.deepEqual(typeLoads(text), [
    "typeImport@1",
    "typeImport@3",
    "typeImport@4",
    "typeImport@5",
    "typeImport@8",
  ]);
});

/** @type {ReadonlyArray<readonly [string, string]>} */
const callForms = [
  ["import()", `const lazy = () => import("node:sqlite");`],
  ["parenthesized import()", `const lazy = () => import(("node:sqlite"));`],
  ["require()", `const sqlite = require("node:sqlite");`],
  [
    "process.getBuiltinModule",
    `const sqlite = process.getBuiltinModule("node:sqlite");`,
  ],
  [
    "a createRequire call",
    `const sqlite = createRequire(import.meta.url)("node:sqlite");`,
  ],
  [
    "a createRequire binding",
    `const load = createRequire(import.meta.url);\nconst sqlite = load("node:sqlite");`,
  ],
  ["module.require", `const sqlite = module.require("node:sqlite");`],
  ["globalThis.require", `const sqlite = globalThis.require("node:sqlite");`],
];

callForms.forEach(([form, text]) => {
  void test(`reports a value load through ${form}`, () => {
    assert.equal(valueLoads(`${text}\n`).length, 1, text);
    assert.deepEqual(typeLoads(`${text}\n`), []);
  });
});

void test("ignores script text, comments and other modules", () => {
  const text = `// node:sqlite stays behind the store.
const script = 'const { DatabaseSync } = require("node:sqlite");';
const name = "node:sqlite";
const error = new Error("node:sqlite");
import { readFile } from "node:fs/promises";
const other = () => import("sqlite3");
`;
  assert.deepEqual([...valueLoads(text), ...typeLoads(text)], []);
});

void test("covers Node testing helpers, not tests or other workspaces", () => {
  assert.deepEqual(
    reportsOf(
      sqliteTypeImport,
      "services/node/src/orders/testing/db.ts",
      importer,
    ),
    ["typeImport@1"],
  );
  assert.deepEqual(
    reportsOf(
      sqliteTypeImport,
      "services/node/src/orders/reader.test.ts",
      importer,
    ),
    [],
  );
  assert.deepEqual(
    reportsOf(
      sqliteTypeImport,
      "packages/example/src/orders/reader.ts",
      importer,
    ),
    [],
  );
});

void test("the store's SQLite adapter is exactly the two transaction files, for types alone", () => {
  const allowed = effectBoundariesPolicy.boundaryAdapters.filter(({ allows }) =>
    allows.some((capability) => capability.startsWith("sqlite-")),
  );
  assert.deepEqual(
    allowed.map(({ allows, files }) => ({ allows, files })),
    [
      {
        allows: ["sqlite-type-import/typeImport"],
        files: [
          "services/node/src/storage/transaction/before-commit.ts",
          "services/node/src/storage/transaction/transaction.ts",
        ],
      },
    ],
  );
  assert.deepEqual(
    reportsOf(
      sqliteTypeImport,
      "services/node/src/storage/transaction/transaction.ts",
      importer,
    ),
    [],
  );
});

/**
 * A repository fixture: the files, and the ledger of the two rules.
 * @param {Readonly<Record<string, string>>} files
 * @param {Readonly<Record<string, Readonly<Record<string, number>>>>} ledger
 * @param {(root: string) => Promise<void> | void} callback
 */
const withRepository = async (files, ledger, callback) => {
  const root = mkdtempSync(join(tmpdir(), "maia-sqlite-import-"));
  try {
    Object.entries(files).forEach(([path, text]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
    mkdirSync(join(root, "scripts/quality/lint-policy"), { recursive: true });
    writeFileSync(
      join(root, baselinePath),
      JSON.stringify({ effectBoundaries: ledger }),
    );
    await callback(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root @param {ReadonlyArray<string>} paths */
const ratchet = (root, paths) =>
  checkRulesetBaseline(effectBoundariesRuleset, { paths, root }).findings;

/** @param {string} file @param {string} id */
const newViolation = (file, id) =>
  `${file}: new ${id} violation; run ESLint on it and fix it, because the baseline only shrinks (docs/contributing/effect.mdx#baseline)`;

void test("a new importing file fails the ratchet", () =>
  withRepository(
    { [nodeFile]: importer, [oldFile]: importer },
    { [typeRule]: { [oldFile]: 1 } },
    (root) => {
      assert.deepEqual(ratchet(root, [nodeFile, oldFile]), [
        newViolation(nodeFile, typeRule),
      ]);
    },
  ));

void test("a baselined type import that starts loading values fails the ratchet", () =>
  withRepository(
    { [oldFile]: valueImporter },
    { [typeRule]: { [oldFile]: 1 } },
    (root) => {
      assert.deepEqual(ratchet(root, [oldFile]), [
        newViolation(oldFile, valueRule),
        `${baselinePath}: remove the resolved ${typeRule} entry for ${oldFile}`,
      ]);
    },
  ));

/** @param {string} root */
const lintImporter = async (root) => {
  const eslint = new ESLint({
    cwd: root,
    overrideConfig: [
      makeEffectBoundaries({ baselineFile: join(root, baselinePath), root }),
    ],
    overrideConfigFile: true,
  });
  const [result] = await eslint.lintText(valueImporter, {
    filePath: join(root, nodeFile),
  });
  return (result?.messages ?? []).map(({ message, ruleId: id }) => ({
    id,
    message,
  }));
};

void test("ESLint reports the new importer with the fix named", () =>
  withRepository({}, {}, async (root) => {
    const messages = await lintImporter(root);
    assert.deepEqual(messages, [
      {
        id: valueRule,
        message: messagesOf(sqliteImport, nodeFile, valueImporter)[0],
      },
    ]);
    assert.match(
      messages[0]?.message ?? "",
      /NodeDatabase service in storage\/database.*inImmediateTransaction in storage\/transaction.*effect\.mdx#sqlite-imports/u,
    );
    assert.match(
      messagesOf(sqliteTypeImport, nodeFile, importer)[0] ?? "",
      /NodeDatabaseResource from storage\/database.*effect\.mdx#sqlite-imports/u,
    );
  }));

void test("a baseline entry whose file no longer imports node:sqlite, or is gone, fails until removed", () =>
  withRepository(
    { [nodeFile]: clean },
    { [typeRule]: { [nodeFile]: 1, "services/node/src/orders/deleted.ts": 1 } },
    (root) => {
      assert.deepEqual(ratchet(root, [nodeFile]), [
        `${baselinePath}: remove the resolved ${typeRule} entry for ${nodeFile}`,
        `${baselinePath}: remove the resolved ${typeRule} entry for services/node/src/orders/deleted.ts`,
      ]);
    },
  ));
