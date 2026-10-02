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
export type { EventEmitter } from "node:events";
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

void test("a named type import keeps the module loaded at runtime and counts", () => {
  assert.deepEqual(
    reportsOf(
      restrictedImports,
      applicationFile(),
      'import { type IncomingMessage } from "node:http";\n',
    ),
    ["http@1"],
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
    messagesOf(restrictedImports, applicationFile(), 'import "node:fs";\n'),
    [
      "Use FileSystem from effect with the NodeFileSystem layer, not node:fs; descriptor-level no-follow access belongs in the secure filesystem adapter (docs/effect.md#restricted-imports).",
    ],
  );
});
