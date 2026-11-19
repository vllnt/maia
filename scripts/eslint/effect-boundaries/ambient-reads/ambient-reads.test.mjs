import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { ambientReads } from "./ambient-reads.mjs";

void test("accepts Effect services and explicit values", () => {
  const text = `import { Clock, Config, Effect, Random, Schema } from "effect";
import { createHash, randomBytes } from "node:crypto";
export const now = Clock.currentTimeMillis;
export const port = Config.number("PORT");
export const roll = Random.next;
export const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
export const at = new Date(0);
export const parsed = new Date("2026-10-02");
export const text = JSON.stringify({ a: 1 });
export const digest = createHash("sha256");
export const bytes = randomBytes(8);
export const environment = (options: { env: Record<string, string> }) => options.env;
`;
  assert.deepEqual(reportsOf(ambientReads, applicationFile(), text), []);
});

void test("rejects environment, JSON, clock and random reads in every form", () => {
  const text = `import process, { env } from "node:process";
import { randomUUID } from "node:crypto";
import * as nodeCrypto from "node:crypto";
export const home = process.env.HOME;
export const copy = { ...globalThis.process.env };
export const value = JSON.parse("{}");
export const now = Date.now();
export const date = new Date();
export const roll = Math.random();
export const id = randomUUID();
export const webId = crypto.randomUUID();
export const nodeId = nodeCrypto.randomUUID();
export const globalId = globalThis.crypto.randomUUID();
`;
  assert.deepEqual(reportsOf(ambientReads, applicationFile(), text), [
    "processEnv@1",
    "processEnv@4",
    "processEnv@5",
    "jsonParse@6",
    "clock@7",
    "clock@8",
    "random@9",
    "uuid@10",
    "uuid@11",
    "uuid@12",
    "uuid@13",
  ]);
});

void test("an aliased randomUUID import counts at each call", () => {
  const text = `import { randomUUID as makeId } from "node:crypto";
export const first = makeId();
export const second = makeId();
`;
  assert.deepEqual(reportsOf(ambientReads, applicationFile(), text), [
    "uuid@2",
    "uuid@3",
  ]);
});

void test("tests are out of scope and messages name the service", () => {
  assert.deepEqual(reportsOf(ambientReads, testFile(), "Date.now();\n"), []);
  assert.match(
    messagesOf(ambientReads, applicationFile(), "process.env.X;\n")[0] ?? "",
    /^Read configuration through Config with a ConfigProvider layer.+\(docs\/contributing\/effect\.mdx#ambient-reads\)\.$/u,
  );
});

void test("resolves process, Date and crypto through the scopes that bind them", () => {
  const text = `import proc from "node:process";
import { Date as LocalDate } from "./date.js";
import { now as Date } from "./clock.js";
export const fromInjected = (crypto: { randomUUID: () => string }) => crypto.randomUUID();
export const fromPort = (deps: { crypto: Crypto }) => deps.crypto.randomUUID();
export const local = Date.now();
export const home = proc.env.HOME;
export const { env } = process;
export const text = globalThis.Date();
export const parsed = new LocalDate(1);
`;
  assert.deepEqual(reportsOf(ambientReads, applicationFile(), text), [
    "processEnv@7",
    "processEnv@8",
    "clock@9",
  ]);
});

void test("reports randomUUID through a named webcrypto import", () => {
  assert.deepEqual(
    reportsOf(
      ambientReads,
      applicationFile(),
      'import { webcrypto } from "node:crypto";\nexport const id = webcrypto.randomUUID();\n',
    ),
    ["uuid@2"],
  );
});
