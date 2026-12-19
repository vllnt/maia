import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import console from "node:console";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  renderBoundOperations,
  syncBoundOperations,
} from "./bound-operations.mjs";

/** @typedef {import("./bound-operations.mjs").RegistryOperation} RegistryOperation */

/** @type {ReadonlyArray<RegistryOperation>} */
const operations = [
  {
    method: "b.second",
    policy: { idempotency: "none" },
    sdk: { operation: "call" },
  },
  {
    method: "z.method",
    policy: { idempotency: "command-id" },
    sdk: { operation: "zMethod" },
  },
  { method: "x.hidden", policy: { idempotency: "none" }, sdk: false },
  {
    method: "a.first",
    policy: { idempotency: "command-id" },
    sdk: { operation: "call" },
  },
];

/** @param {(target: string) => void} body */
const inTemporaryDirectory = (body) => {
  const directory = mkdtempSync(join(tmpdir(), "sdk-bound-operations-"));
  try {
    body(join(directory, "bound-operations.ts"));
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** @param {() => void} body @returns {string} */
const stderrOf = (body) => {
  /** @type {Array<string>} */
  const lines = [];
  const original = console.error;
  console.error = (/** @type {unknown} */ line) => {
    lines.push(String(line));
  };
  try {
    body();
  } finally {
    console.error = original;
  }
  return lines.join("\n");
};

void test("renders each call-bound operation and its idempotency in registry order", () => {
  const rendered = renderBoundOperations(operations);
  assert.match(
    rendered,
    /export const CALL_BOUND_OPERATIONS = \[\n {2}\["b\.second", "none"\],\n {2}\["a\.first", "command-id"\],\n\] as const;\n$/u,
  );
  assert.doesNotMatch(rendered, /z\.method|x\.hidden/u);
  assert.equal(renderBoundOperations(operations), rendered);
});

void test("--check passes a matching table and writes nothing", () => {
  inTemporaryDirectory((target) => {
    writeFileSync(target, renderBoundOperations(operations));
    const before = statSync(target).mtimeMs;
    assert.equal(
      syncBoundOperations({ mode: "--check", operations, target }),
      0,
    );
    assert.equal(statSync(target).mtimeMs, before);
  });
});

void test("--check fails a stale table, names the fix and leaves the file as it was", () => {
  inTemporaryDirectory((target) => {
    const stale = renderBoundOperations(operations.slice(1));
    writeFileSync(target, stale);
    let code;
    const message = stderrOf(() => {
      code = syncBoundOperations({ mode: "--check", operations, target });
    });
    assert.equal(code, 1);
    assert.match(message, /pnpm pins:write/u);
    assert.equal(readFileSync(target, "utf8"), stale);
  });
});

void test("--check fails a missing table and does not create it", () => {
  inTemporaryDirectory((target) => {
    let code;
    stderrOf(() => {
      code = syncBoundOperations({ mode: "--check", operations, target });
    });
    assert.equal(code, 1);
    assert.equal(existsSync(target), false);
  });
});

void test("--write regenerates a missing or stale table, and a repeated write changes nothing", () => {
  inTemporaryDirectory((target) => {
    assert.equal(
      syncBoundOperations({ mode: "--write", operations, target }),
      0,
    );
    const written = readFileSync(target, "utf8");
    assert.equal(written, renderBoundOperations(operations));

    writeFileSync(target, "stale");
    assert.equal(
      syncBoundOperations({ mode: "--write", operations, target }),
      0,
    );
    assert.equal(readFileSync(target, "utf8"), written);

    const before = statSync(target).mtimeMs;
    assert.equal(
      syncBoundOperations({ mode: "--write", operations, target }),
      0,
    );
    assert.equal(statSync(target).mtimeMs, before);
    assert.equal(
      syncBoundOperations({ mode: "--check", operations, target }),
      0,
    );
  });
});

void test("the command refuses a run with no mode", () => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("bound-operations.mjs", import.meta.url))],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /Usage: bound-operations\.mjs --check \| --write/u,
  );
});
