import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { immediateTransaction } from "./immediate-transaction.mjs";

void test("accepts the shared helper and other SQL", () => {
  const text = `import { inImmediateTransaction } from "../storage/transaction/index.js";
export const write = (database: Db) =>
  inImmediateTransaction(database, () => {
    database.exec("INSERT INTO item (id) VALUES (1)");
    database.exec("SAVEPOINT claim");
  });
export const begin = (queue: Queue) => queue.begin("BEGIN IMMEDIATE");
`;
  assert.deepEqual(
    reportsOf(immediateTransaction, applicationFile(), text),
    [],
  );
});

void test("rejects every BEGIN form passed to exec", () => {
  const text = `database.exec("BEGIN IMMEDIATE");
database.exec("begin");
database.exec(\`BEGIN EXCLUSIVE\`);
write.database.exec("  BEGIN DEFERRED TRANSACTION");
write.database.exec(nested ? "SAVEPOINT follow_up" : "BEGIN IMMEDIATE");
`;
  assert.deepEqual(reportsOf(immediateTransaction, applicationFile(), text), [
    "immediateTransaction@1",
    "immediateTransaction@2",
    "immediateTransaction@3",
    "immediateTransaction@4",
    "immediateTransaction@5",
  ]);
});

void test("reads the SQL argument, not the receiver", () => {
  const text = `getDb("BEGIN IMMEDIATE").exec("SELECT 1");
`;
  assert.deepEqual(
    reportsOf(immediateTransaction, applicationFile(), text),
    [],
  );
});

void test("does not treat other words as BEGIN", () => {
  const text = `database.exec("BEGINNING");
database.exec("SELECT 'BEGIN'");
`;
  assert.deepEqual(
    reportsOf(immediateTransaction, applicationFile(), text),
    [],
  );
});

void test("leaves test files to their own rules", () => {
  assert.deepEqual(
    reportsOf(
      immediateTransaction,
      testFile(),
      `database.exec("BEGIN IMMEDIATE");\n`,
    ),
    [],
  );
});

void test("links the message to the immediate-transactions section", () => {
  const [message] = messagesOf(
    immediateTransaction,
    applicationFile(),
    `database.exec("BEGIN IMMEDIATE");\n`,
  );
  assert.match(
    message ?? "",
    /docs\/contributing\/effect\.mdx#immediate-transactions/u,
  );
});
