import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { sqlRowAssertion } from "./sql-row-assertion.mjs";

void test("accepts a row decoded with a schema and reads that assert nothing", () => {
  const text = `const decode = Schema.decodeUnknownSync(rowSchema);
export const read = (database: Db) => decode(database.prepare("SELECT 1").get());
export const count = (database: Db) => database.prepare("SELECT 1").all().length;
export const other = (map: Map<string, number>) => map.get("a") as number;
`;
  assert.deepEqual(reportsOf(sqlRowAssertion, applicationFile(), text), []);
});

void test("rejects get, all and iterate under as, as unknown as and angle brackets", () => {
  const text = `export const a = database.prepare("S").get(1) as Row | undefined;
export const b = database.prepare("S").all() as unknown as readonly Row[];
export const c = (database.prepare("S").iterate() as Iterable<Row>);
export const d = <Row>database.prepare("S").get();
`;
  assert.deepEqual(reportsOf(sqlRowAssertion, applicationFile(), text), [
    "sqlRowAssertion@1",
    "sqlRowAssertion@2",
    "sqlRowAssertion@3",
    "sqlRowAssertion@4",
  ]);
});

void test("follows a name bound once to a prepared statement and reports a chain once", () => {
  const text = `const statement = database.prepare("S");
export const a = statement.get(1) as Row;
export const b = (statement.all() as unknown) as Row[];
`;
  assert.deepEqual(reportsOf(sqlRowAssertion, applicationFile(), text), [
    "sqlRowAssertion@2",
    "sqlRowAssertion@3",
  ]);
});

void test("resolves a statement name through its own scope only", () => {
  const text = `export const first = (database: Db) => {
  const statement = database.prepare("S");
  return statement.get(1) as Row;
};
export const second = (statement: Map<string, number>) =>
  statement.get("a") as number;
export const third = (database: Db) => {
  let statement = database.prepare("S");
  statement = database.prepare("T");
  return statement.get(1) as Row;
};
export const fourth = (database: Db) => {
  const statement = database.prepare("S");
  const inner = (statement: Map<string, number>) => statement.get("a") as number;
  return [statement.all() as Row[], inner];
};
export const fifth = (statement: Map<string, number>) => {
  {
    const other = statement.get("a") as number;
    return other;
  }
};
`;
  assert.deepEqual(reportsOf(sqlRowAssertion, applicationFile(), text), [
    "sqlRowAssertion@3",
    "sqlRowAssertion@15",
  ]);
});

void test("a catch parameter or a class named like a statement is not one", () => {
  const text = `export const first = (database: Db) => {
  const statement = database.prepare("S");
  try {
    return statement.get(1) as Row;
  } catch (statement) {
    return (statement as Map<string, number>).get("a") as number;
  }
};
export const second = (database: Db) => {
  const statement = database.prepare("S");
  class Holder {
    static run(statement: Map<string, number>) {
      return statement.get("a") as number;
    }
  }
  return [statement.all() as Row[], Holder];
};
export class statement {
  static get(key: string) {
    return key;
  }
}
export const third = statement.get("a") as string;
`;
  assert.deepEqual(reportsOf(sqlRowAssertion, applicationFile(), text), [
    "sqlRowAssertion@4",
    "sqlRowAssertion@16",
  ]);
});

void test("sees through a non-null assertion", () => {
  const text = `export const a = database.prepare("S").get(1)! as Row;\n`;
  assert.deepEqual(reportsOf(sqlRowAssertion, applicationFile(), text), [
    "sqlRowAssertion@1",
  ]);
});

void test("tests are out of scope and the message links the rule", () => {
  const text = `export const a = database.prepare("S").get() as Row;\n`;
  assert.deepEqual(reportsOf(sqlRowAssertion, testFile(), text), []);
  assert.match(
    messagesOf(sqlRowAssertion, applicationFile(), text)[0] ?? "",
    /\(docs\/contributing\/effect\.mdx#sql-row-assertion\)\.$/u,
  );
});
