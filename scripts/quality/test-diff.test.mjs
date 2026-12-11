import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

import {
  canonicalJson,
  checkVectors,
  firstDifference,
  HOST_ABI_OPCODES,
  ignorePaths,
  MINIMUM_OPERATIONS,
  missingOpcodes,
  NATIVE_UNAVAILABLE,
  normalize,
  substitute,
  targetFor,
} from "./test-diff.mjs";

/**
 * @template TValue
 * @param {string} path @returns {TValue}
 */
const fixture = (path) => {
  /** @type {unknown} */
  const value = JSON.parse(
    readFileSync(
      join(repositoryRoot, "scripts/quality/fixtures", path),
      "utf8",
    ),
  );
  return /** @type {TValue} */ (value);
};

/** @typedef {import("./test-diff.mjs").Vector} Vector */
/** @typedef {import("./test-diff.mjs").OperationCase} OperationCase */

const hex = (/** @type {string} */ character) => character.repeat(32);
const context = () => ({
  ids: new Map(),
  now: Date.parse("2026-12-11T12:00:00.000Z"),
  root: "/run/root",
});

void test("canonical JSON sorts keys at every depth and keeps array order", () => {
  assert.equal(
    canonicalJson(JSON.parse('{"b":[{"d":1,"c":2},3],"a":{"f":1,"e":2}}')),
    '{"a":{"e":2,"f":1},"b":[{"c":2,"d":1},3]}',
  );
});

void test("normalize numbers generated IDs by first appearance in sorted key order", () => {
  const session = `session_${hex("a")}`;
  const project = `project_${hex("b")}`;
  const input = JSON.parse(
    `{"b":{"id":"${session}","text":"Session ${session} has no executor"},"a":"${project}"}`,
  );
  assert.deepEqual(normalize(input, context()), {
    a: "project_<1>",
    b: { id: "session_<2>", text: "Session session_<2> has no executor" },
  });
});

void test("normalize replaces cursors, digests, tokens, the run folder and times near the run", () => {
  assert.deepEqual(
    normalize(
      {
        cursor: "ev1.eyJzZXEiOiIxIn0abc",
        digest: `sha256:${hex("c")}${hex("c")}`,
        far: "2099-01-01T00:00:00.000Z",
        near: "2026-12-11T13:00:00.000Z",
        path: "/run/root/repository",
        proof: `${"a1".repeat(21)}b`,
      },
      context(),
    ),
    {
      cursor: "<cursor:1>",
      digest: "<sha256:2>",
      far: "2099-01-01T00:00:00.000Z",
      near: "<time>",
      path: "<root>/repository",
      proof: "<token>",
    },
  );
});

void test("an ID of 43 characters stays an ID, not a token", () => {
  assert.equal(
    normalize(`port_lease_${hex("d")}`, context()),
    "port_lease_<1>",
  );
});

void test("ignored paths become placeholders, with * for every item", () => {
  assert.deepEqual(
    ignorePaths({ a: { b: 1, c: 2 }, list: [{ port: 1 }, { port: 2 }] }, [
      "a.b",
      "list.*.port",
    ]),
    {
      a: { b: "<ignored>", c: 2 },
      list: [{ port: "<ignored>" }, { port: "<ignored>" }],
    },
  );
});

void test("the first difference names its path and both sides", () => {
  assert.equal(firstDifference({ a: [1, 2] }, { a: [1, 2] }), undefined);
  assert.equal(
    firstDifference({ a: { b: 1, c: 2 } }, { a: { b: 1, c: 3 } }),
    "$.a.c: expected 2, got 3",
  );
  assert.equal(firstDifference({ a: 1 }, {}), "$.a: expected 1, got nothing");
});

void test("substitution fills saved values and names one that is missing", () => {
  const values = new Map([["id", "session_1"]]);
  assert.deepEqual(substitute({ argv: ["show", "${id}"] }, values), {
    argv: ["show", "session_1"],
  });
  assert.throws(
    () => substitute("${other}", values),
    /no saved value named other/u,
  );
});

void test("vectors fail without a golden or on a different output; --write records them", () => {
  /** @type {Array<Vector>} */
  const vectors = [
    { expected: { output: "a" }, id: "same", input: 1, kind: "k" },
    { expected: { output: "a" }, id: "other", input: 1, kind: "k" },
    { id: "new", input: 1, kind: "k" },
  ];
  const results = [
    { id: "same", output: "a" },
    { id: "other", output: "b" },
    { id: "new", output: "c" },
  ];
  assert.deepEqual(checkVectors(vectors, results, false), [
    'other: $.output: expected "a", got "b"',
    "new: no golden; record it with --write",
  ]);
  assert.deepEqual(checkVectors(vectors, results, true), []);
  assert.deepEqual(vectors[2]?.expected, { output: "c" });
});

void test("the suite's opcode list is exactly the process-host ABI the Node source declares", () => {
  const contract = readFileSync(
    join(
      repositoryRoot,
      "services/node/src/runtime/process/resource/native-host/protocol/contract.ts",
    ),
    "utf8",
  );
  const block =
    /processHostMessageType = \{([^}]*)\}/u.exec(contract)?.[1] ?? "";
  const declared = [...block.matchAll(/:\s*(0x[0-9a-f_]+|[0-9_]+),/giu)]
    .map((match) => Number((match[1] ?? "").replaceAll("_", "")))
    .toSorted((left, right) => left - right);
  assert.equal(declared.length, 23);
  assert.deepEqual(declared, HOST_ABI_OPCODES);
});

void test("every opcode has an encode and a decode vector with a golden", () => {
  /** @type {{ vectors: Array<Vector> }} */
  const { vectors } = fixture("host-abi-vectors.json");
  assert.deepEqual(missingOpcodes(vectors, []), []);
  /** @type {{ vectors: Array<Vector> }} */
  const journal = fixture("journal-vectors.json");
  [...vectors, ...journal.vectors].forEach((vector) => {
    assert.notEqual(vector.expected, undefined, `${vector.id} has a golden`);
  });
  assert.deepEqual(
    missingOpcodes(vectors, ["encode-0x8001-prepared: differs"]),
    [0x80_01],
  );
});

void test("the operation cases have unique ids, goldens and enough operations past the schema", () => {
  /** @type {{ cases: Array<OperationCase> }} */
  const { cases } = fixture("operation-cases.json");
  const ids = cases.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  const operations = new Set(
    cases
      .filter(({ expected }) => {
        assert.notEqual(expected, undefined);
        return !canonicalJson(expected).includes('"code":"frame_invalid"');
      })
      .flatMap(({ method, operations: sent = [] }) =>
        method === undefined ? sent : [method],
      ),
  );
  assert.ok(
    operations.size >= MINIMUM_OPERATIONS,
    `${String(operations.size)} operations`,
  );
});

void test("the native target fails with its reason, not a pass", () => {
  assert.throws(() => targetFor("native"), { message: NATIVE_UNAVAILABLE });
  const native = runCommand({
    arguments: ["scripts/quality/test-diff.mjs", "--target", "native"],
    command: process.execPath,
    cwd: repositoryRoot,
  });
  assert.equal(native.status, 1);
  assert.equal(native.stderr.trim(), `test:diff: ${NATIVE_UNAVAILABLE}`);
  const unnamed = runCommand({
    arguments: ["scripts/quality/test-diff.mjs"],
    command: process.execPath,
    cwd: repositoryRoot,
  });
  assert.equal(unnamed.status, 2);
  assert.match(unnamed.stderr, /--target node\|native/u);
});
