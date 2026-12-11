import assert from "node:assert/strict";
import test from "node:test";

import {
  buildShards,
  checkCatalog,
  compareSchemas,
  exitCodeOf,
} from "./catalog-lock.mjs";

/** @typedef {import("./catalog-lock.mjs").CatalogOperation} CatalogOperation */

/** A string field long enough that the shard keeps one copy of it. */
const shared = {
  description: "x".repeat(300),
  maxLength: 64,
  minLength: 1,
  type: "string",
};

const input = {
  additionalProperties: false,
  properties: {
    commandId: shared,
    priority: { enum: ["high", "low"], type: "string" },
    text: { type: "string" },
  },
  required: ["commandId", "text"],
  type: "object",
  "x-maia-opaque": [".text: text of at most 8192 UTF-8 bytes"],
};

const output = {
  anyOf: [
    {
      properties: { kind: { const: "created" }, taskId: shared },
      required: ["kind", "taskId"],
      type: "object",
    },
    {
      properties: { kind: { const: "duplicate" } },
      required: ["kind"],
      type: "object",
    },
  ],
};

/** @type {CatalogOperation} */
const operation = {
  domain: "board",
  error: {
    schema: { properties: { code: { type: "string" } }, type: "object" },
  },
  id: "board.task.create",
  input: { schema: input },
  output: { schema: output },
  risk: "reversible",
  scope: ["paired-operator"],
  surfaces: ["cli", "sdk"],
};

const shards = buildShards([operation], new Map(), "maia.protocol/v1alpha1");

/** @param {ReadonlyArray<CatalogOperation>} catalog */
const check = (catalog) => {
  const findings = checkCatalog(shards, catalog);
  return { ...findings, exit: exitCodeOf(findings) };
};

/**
 * The operation with its input changed.
 * @param {Readonly<Record<string, unknown>>} change
 * @returns {CatalogOperation}
 */
const withInput = (change) => ({
  ...operation,
  input: { schema: { ...input, ...change } },
});

/** @param {Readonly<Record<string, unknown>>} properties */
const fields = (properties) => ({ ...input.properties, ...properties });

/** Each case: a catalog and the finding it must report. */
const breakingCases = [
  {
    catalog: [
      withInput({
        properties: fields({ path: { type: "string" } }),
        required: [...input.required, "path"],
      }),
    ],
    finding: "board.task.create input: adds the required field path",
    name: "added required field",
  },
  {
    catalog: [{ ...operation, risk: "destructive" }],
    finding: "board.task.create: risk changes from reversible to destructive",
    name: "changed risk",
  },
  {
    catalog: [{ ...operation, scope: ["loopback-only", "paired-operator"] }],
    finding:
      "board.task.create: scope changes from [paired-operator] to [loopback-only, paired-operator]",
    name: "changed scope",
  },
  {
    catalog: [withInput({ properties: fields({ text: { type: "number" } }) })],
    finding: "board.task.create input.text: type changes",
    name: "changed type",
  },
  {
    catalog: [
      withInput({
        "x-maia-opaque": [".text: text of at most 4096 UTF-8 bytes"],
      }),
    ],
    finding:
      "board.task.create input: drops or changes the opaque constraint .text: text of at most 8192 UTF-8 bytes",
    name: "changed opaque constraint",
  },
  {
    catalog: [{ ...operation, surfaces: ["sdk"] }],
    finding: "board.task.create: drops the cli surface",
    name: "dropped surface",
  },
  {
    catalog: [
      withInput({
        "x-maia-opaque": [...input["x-maia-opaque"], ".commandId: a unique ID"],
      }),
    ],
    finding:
      "board.task.create input: adds the opaque constraint .commandId: a unique ID",
    name: "new opaque constraint on an existing field",
  },
  {
    catalog: [
      withInput({
        properties: fields({ priority: { enum: ["high"], type: "string" } }),
      }),
    ],
    finding: 'board.task.create input.priority: no longer admits "low"',
    name: "narrowed enum",
  },
  {
    catalog: [
      { ...operation, output: { schema: { anyOf: [output.anyOf[0]] } } },
    ],
    finding:
      'board.task.create output: drops the union member kind="duplicate"',
    name: "narrowed literal union",
  },
  {
    catalog: [withInput({ required: [...input.required, "priority"] })],
    finding: "board.task.create input: the field priority turns required",
    name: "optional field turned required",
  },
  {
    catalog: [
      withInput({
        properties: { commandId: shared, priority: input.properties.priority },
        required: ["commandId"],
      }),
    ],
    finding: "board.task.create input: removes the field text",
    name: "removed field",
  },
  {
    catalog: [],
    finding: "board.task.create: removes the operation",
    name: "removed operation",
  },
];

const additiveCases = [
  {
    catalog: [operation, { ...operation, id: "board.task.copy" }],
    finding: "board.task.copy: adds the operation",
    name: "added operation",
  },
  {
    catalog: [withInput({ properties: fields({ note: { type: "string" } }) })],
    finding: "board.task.create input: adds the optional field note",
    name: "added optional field",
  },
  {
    catalog: [
      withInput({
        properties: fields({ note: { type: "string" } }),
        "x-maia-opaque": [".note: a one-line note", ...input["x-maia-opaque"]],
      }),
    ],
    finding:
      "board.task.create input: adds the opaque constraint .note: a one-line note",
    name: "added optional field with an opaque constraint",
  },
  {
    catalog: [{ ...operation, surfaces: ["cli", "mobile", "sdk"] }],
    finding: "board.task.create: adds the mobile surface",
    name: "added surface",
  },
  {
    catalog: [
      withInput({
        properties: fields({
          priority: { enum: ["high", "low", "urgent"], type: "string" },
        }),
      }),
    ],
    finding: 'board.task.create input.priority: admits "urgent"',
    name: "widened enum",
  },
];

void test("stores each schema once by digest and a repeated subtree once more", () => {
  const [shard] = shards;
  assert.equal(shard?.operations[0]?.since, "maia.protocol/v1alpha1");
  assert.match(JSON.stringify(shard?.schemas), /"\$ref":"#\/schemas\/sha256:/u);
  assert.deepEqual(check([operation]), { additive: [], breaking: [], exit: 0 });
});

void test("keeps the version an operation entered the lock under", () => {
  const [entry] = shards[0]?.operations ?? [];
  assert.ok(entry);
  const [rewritten] = buildShards(
    [operation],
    new Map([[entry.id, entry]]),
    "maia.protocol/v2",
  );
  assert.equal(rewritten?.operations[0]?.since, "maia.protocol/v1alpha1");
});

void test("exits 1 on each breaking change", () => {
  breakingCases.forEach(({ catalog, finding, name }) => {
    const result = check(catalog);
    assert.equal(result.exit, 1, name);
    assert.ok(
      result.breaking.includes(finding),
      `${name}: ${result.breaking.join("; ")}`,
    );
  });
});

void test("exits 0 on each additive change and names it", () => {
  additiveCases.forEach(({ catalog, finding, name }) => {
    const result = check(catalog);
    assert.deepEqual(result.breaking, [], name);
    assert.equal(result.exit, 0, name);
    assert.ok(
      result.additive.includes(finding),
      `${name}: ${result.additive.join("; ")}`,
    );
  });
});

void test("fails closed on a schema the exporter cannot write", () => {
  const failed = { failure: "it holds a $ref, which the lock cannot compare" };
  const result = check([{ ...operation, input: failed }]);
  assert.equal(result.exit, 1);
  assert.deepEqual(result.breaking, [
    "board.task.create input: its JSON Schema cannot be exported (it holds a $ref, which the lock cannot compare), so no change to it can be classified",
  ]);
  assert.throws(
    () =>
      buildShards(
        [{ ...operation, input: failed }],
        new Map(),
        "maia.protocol/v1alpha1",
      ),
    /board\.task\.create input JSON Schema cannot be exported/u,
  );
});

void test("refuses a lock whose stored schema no longer matches its digest", () => {
  const [shard] = shards;
  assert.ok(shard);
  const digest = shard.operations[0]?.input ?? "";
  const tampered = {
    ...shard,
    schemas: { ...shard.schemas, [digest]: { type: "object" } },
  };
  assert.throws(
    () => checkCatalog([tampered], [operation]),
    /does not match its digest; run --write/u,
  );
});

void test("breaks on a change it cannot prove additive and ignores annotations", () => {
  assert.deepEqual(
    compareSchemas(
      { maxLength: 64, type: "string" },
      { maxLength: 32, type: "string" },
      "x",
    ),
    {
      additive: [],
      breaking: ["x: maxLength changes"],
    },
  );
  assert.deepEqual(
    compareSchemas(
      { description: "a", type: "string" },
      { description: "b", type: "string" },
      "x",
    ),
    {
      additive: [],
      breaking: [],
    },
  );
});
