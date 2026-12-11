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
import { messagesOf, reportsOf } from "../testing/fixture.mjs";

import { sqliteImport } from "./sqlite-import.mjs";

const ruleId = "maia-effect/sqlite-import";
const nodeFile = "services/node/src/orders/reader.ts";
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

void test("reports every form that loads node:sqlite, type-only ones included", () => {
  const text = `import type { DatabaseSync } from "node:sqlite";
import { constants } from "node:sqlite";
import type * as NodeSqlite from "node:sqlite";
export type { StatementSync } from "node:sqlite";
const lazy = () => import("node:sqlite");
const { DatabaseSync: Sync } = require("node:sqlite");
type Module = typeof import("node:sqlite");
import sqlite = require("node:sqlite");
`;
  assert.deepEqual(reportsOf(sqliteImport, nodeFile, text), [
    "directImport@1",
    "directImport@2",
    "directImport@3",
    "directImport@4",
    "directImport@5",
    "directImport@6",
    "directImport@7",
    "directImport@8",
  ]);
});

void test("ignores script text, comments and other modules", () => {
  const text = `// node:sqlite stays behind the store.
const script = 'const { DatabaseSync } = require("node:sqlite");';
const name = "node:sqlite";
import { readFile } from "node:fs/promises";
const other = () => import("sqlite3");
`;
  assert.deepEqual(reportsOf(sqliteImport, nodeFile, text), []);
});

void test("covers Node testing helpers, not tests or other workspaces", () => {
  assert.deepEqual(
    reportsOf(sqliteImport, "services/node/src/orders/testing/db.ts", importer),
    ["directImport@1"],
  );
  assert.deepEqual(
    reportsOf(
      sqliteImport,
      "services/node/src/orders/reader.test.ts",
      importer,
    ),
    [],
  );
  assert.deepEqual(
    reportsOf(sqliteImport, "packages/example/src/orders/reader.ts", importer),
    [],
  );
});

void test("the store's SQLite adapter may import it", () => {
  assert.deepEqual(
    reportsOf(
      sqliteImport,
      "services/node/src/storage/transaction/transaction.ts",
      importer,
    ),
    [],
  );
});

/**
 * A repository fixture: the files, and the rule's ledger entries.
 * @param {Readonly<Record<string, string>>} files
 * @param {Readonly<Record<string, number>>} ledger
 * @param {(root: string) => Promise<void> | void} callback
 */
const withRepository = async (files, ledger, callback) => {
  const root = mkdtempSync(join(tmpdir(), "maia-sqlite-import-"));
  try {
    Object.entries(files).forEach(([path, text]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
    mkdirSync(join(root, "scripts/quality"), { recursive: true });
    writeFileSync(
      join(root, baselinePath),
      JSON.stringify({ effectBoundaries: { [ruleId]: ledger } }),
    );
    await callback(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root @param {ReadonlyArray<string>} paths */
const ratchet = (root, paths) =>
  checkRulesetBaseline(effectBoundariesRuleset, { paths, root }).findings;

void test("a new importing file fails the ratchet", () =>
  withRepository(
    { [nodeFile]: importer, "services/node/src/orders/old.ts": importer },
    { "services/node/src/orders/old.ts": 1 },
    (root) => {
      assert.deepEqual(
        ratchet(root, [nodeFile, "services/node/src/orders/old.ts"]),
        [
          `${nodeFile}: new ${ruleId} violation; run ESLint on it and fix it, because the baseline only shrinks (docs/contributing/effect.mdx#baseline)`,
        ],
      );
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
        id: ruleId,
        message: messagesOf(sqliteImport, nodeFile, valueImporter)[0],
      },
    ]);
    assert.match(
      messages[0]?.message ?? "",
      /NodeDatabase service in storage\/database.*inImmediateTransaction in storage\/transaction/u,
    );
  }));

void test("a baseline entry whose file no longer imports node:sqlite, or is gone, fails until removed", () =>
  withRepository(
    { [nodeFile]: clean },
    { [nodeFile]: 1, "services/node/src/orders/deleted.ts": 1 },
    (root) => {
      assert.deepEqual(ratchet(root, [nodeFile]), [
        `${baselinePath}: remove the resolved ${ruleId} entry for ${nodeFile}`,
        `${baselinePath}: remove the resolved ${ruleId} entry for services/node/src/orders/deleted.ts`,
      ]);
    },
  ));
