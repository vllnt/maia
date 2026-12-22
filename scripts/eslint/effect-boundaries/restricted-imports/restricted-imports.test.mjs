import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { restrictedImports } from "./restricted-imports.mjs";

void test("accepts Effect platform modules and type-only imports", () => {
  const text = `import { FileSystem } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { NodeFileSystem } from "@effect/platform-node-shared/NodeFileSystem";
import type { Stats } from "node:fs";
import type * as Http from "node:http";
import { type IncomingMessage } from "node:http";
export type { EventEmitter } from "node:events";
export { type Dirent } from "node:fs";
type Machine = import("xstate").AnyStateMachine;
import { createHash } from "node:crypto";
`;
  assert.deepEqual(reportsOf(restrictedImports, applicationFile(), text), []);
});

void test("rejects each restricted module in every runtime import form", () => {
  const text = `import { spawn } from "node:child_process";
import { readFile } from "fs/promises";
import * as fs from "node:fs";
import { createServer } from "node:http";
import https from "https";
import { EventEmitter } from "events";
import { createMachine } from "xstate";
import { parse } from "jsonc-parser";
export { setup } from "xstate/lib/setup";
import child = require("child_process");
const later = await import("node:fs/promises");
const required = require("node:https");
`;
  assert.deepEqual(reportsOf(restrictedImports, applicationFile(), text), [
    "childProcess@1",
    "fileSystem@2",
    "fileSystem@3",
    "http@4",
    "http@5",
    "events@6",
    "xstate@7",
    "jsoncParser@8",
    "xstate@9",
    "childProcess@10",
    "fileSystem@11",
    "http@12",
  ]);
});

void test("node:fs counts per value name and sets the primitives Effect lacks apart", () => {
  const text = `import { constants, lstat, mkdir, type Stats } from "node:fs/promises";
import { openSync as open, readFileSync } from "node:fs";
export { realpath } from "node:fs/promises";
`;
  assert.deepEqual(reportsOf(restrictedImports, applicationFile(), text), [
    "secureFileSystem@1",
    "secureFileSystem@1",
    "fileSystem@1",
    "secureFileSystem@2",
    "fileSystem@2",
    "fileSystem@3",
  ]);
});

void test("a secure filesystem adapter may import the primitives, not plain operations", () => {
  assert.deepEqual(
    reportsOf(
      restrictedImports,
      "services/node/src/runtime/instance-lock/instance-lock.ts",
      'import { lstat, open, writeFile } from "node:fs/promises";\n',
    ),
    ["fileSystem@1"],
  );
});

void test("tests may use the restricted modules", () => {
  assert.deepEqual(
    reportsOf(
      restrictedImports,
      testFile(),
      'import { spawn } from "node:child_process";\n',
    ),
    [],
  );
});

void test("messages name the module, the Effect replacement and the policy anchor", () => {
  assert.deepEqual(
    messagesOf(
      restrictedImports,
      applicationFile(),
      'import "node:fs";\nimport { readFile, lstat } from "node:fs/promises";\n',
    ),
    [
      "Use FileSystem from effect with the NodeFileSystem layer instead of node:fs imports (docs/contributing/effect.mdx#restricted-imports).",
      "Use FileSystem from effect with the NodeFileSystem layer instead of node:fs/promises readFile (docs/contributing/effect.mdx#restricted-imports).",
      "Keep the node:fs primitive lstat from node:fs/promises inside an allow-listed secure filesystem adapter; Effect's FileSystem has no no-follow open, lstat, bigint descriptor identity, directory handle, executable check or free-space query (docs/contributing/effect.mdx#boundary-adapters).",
    ],
  );
});

void test("counts the free-space query as a secure filesystem primitive", () => {
  assert.deepEqual(
    messagesOf(
      restrictedImports,
      applicationFile(),
      'import { statfs } from "node:fs/promises";\n',
    ),
    [
      "Keep the node:fs primitive statfs from node:fs/promises inside an allow-listed secure filesystem adapter; Effect's FileSystem has no no-follow open, lstat, bigint descriptor identity, directory handle, executable check or free-space query (docs/contributing/effect.mdx#boundary-adapters).",
    ],
  );
});

void test("a default import binds the whole module beside the names it lists", () => {
  assert.deepEqual(
    reportsOf(
      restrictedImports,
      applicationFile(),
      'import fsx, { open, readFile } from "node:fs";\n',
    ),
    ["fileSystem@1", "secureFileSystem@1", "fileSystem@1"],
  );
});
