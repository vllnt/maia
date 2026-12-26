import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  buildShards,
  CATALOG_LOCK_SCHEMA_VERSION,
  checkCatalog,
  checkLock,
  compareSchemas,
  exitCodeOf,
  placementOf,
  readLock,
  serializeLock,
  shardCapacity,
} from "./catalog-lock.mjs";

/**
 * @typedef {import("./catalog-lock.mjs").CatalogOperation} CatalogOperation
 * @typedef {import("./catalog-lock.mjs").Lock} Lock
 * @typedef {import("./catalog-lock.mjs").LockFile} LockFile
 * @typedef {import("./catalog-lock.mjs").Shard} Shard
 */

/** A string field long enough that the shard keeps one copy of it. */
const shared = {
  description: "x".repeat(300),
  maxLength: 64,
  minLength: 1,
  type: "string",
};

const textLimit = "text of at most 8192 UTF-8 bytes";

/** @param {ReadonlyArray<unknown>} labels */
const limitedText = (labels) => ({ type: "string", "x-maia-opaque": labels });

const input = {
  additionalProperties: false,
  properties: {
    "a.b": { type: "string" },
    commandId: shared,
    labels: { additionalProperties: { type: "string" }, type: "object" },
    priority: { enum: ["high", "low"], type: "string" },
    text: limitedText([textLimit]),
  },
  required: ["commandId", "text"],
  type: "object",
};

const created = {
  additionalProperties: false,
  properties: { kind: { const: "created" }, taskId: shared },
  required: ["kind", "taskId"],
  type: "object",
};

const output = {
  anyOf: [
    created,
    {
      additionalProperties: false,
      properties: { kind: { const: "duplicate" } },
      required: ["kind"],
      type: "object",
    },
  ],
};

const error = {
  additionalProperties: false,
  properties: { code: { enum: ["conflict", "not_found"], type: "string" } },
  required: ["code"],
  type: "object",
};

/** @type {CatalogOperation} */
const operation = {
  domain: "board",
  error: { schema: error },
  id: "board.task.create",
  input: { schema: input },
  output: { schema: output },
  risk: "reversible",
  scope: ["paired-operator"],
  surfaces: ["cli", "sdk"],
};

const version = "maia.protocol/v1alpha1";
const shards = buildShards([operation], new Map(), version);

/**
 * @param {ReadonlyArray<CatalogOperation>} catalog
 * @param {ReadonlyArray<Shard>} locked
 */
const check = (catalog, locked = shards) => {
  const findings = checkCatalog(locked, catalog);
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

/** @param {ReadonlyArray<unknown>} labels */
const withOpaque = (labels) =>
  withInput({ properties: fields({ text: limitedText(labels) }) });

/**
 * The input with labels on one field.
 * @param {string} key @param {Readonly<Record<string, unknown>>} field @param {ReadonlyArray<string>} labels
 */
const labeled = (key, field, labels) =>
  withInput({
    properties: fields({ [key]: { ...field, "x-maia-opaque": labels } }),
  });

/** @param {Readonly<Record<string, unknown>>} schema @returns {CatalogOperation} */
const withOutput = (schema) => ({ ...operation, output: { schema } });

const twice = buildShards(
  [withOpaque([textLimit, textLimit])],
  new Map(),
  version,
);

/** Each case: a catalog, the lock it meets and the finding it must report. */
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
    catalog: [withOpaque(["text of at most 4096 UTF-8 bytes"])],
    finding: `board.task.create input.text: drops or changes the opaque constraint ${textLimit}`,
    name: "changed opaque constraint",
  },
  {
    catalog: [{ ...operation, surfaces: ["sdk"] }],
    finding: "board.task.create: drops the cli surface",
    name: "dropped surface",
  },
  {
    catalog: [labeled("commandId", shared, ["a unique ID"])],
    finding:
      "board.task.create input.commandId: adds the opaque constraint a unique ID",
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
    catalog: [withOutput({ anyOf: [created] })],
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
        properties: Object.fromEntries(
          Object.entries(input.properties).filter(([key]) => key !== "text"),
        ),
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
  {
    catalog: [
      withOutput({
        anyOf: [
          {
            ...created,
            properties: { ...created.properties, note: { type: "string" } },
          },
          output.anyOf[1],
        ],
      }),
    ],
    finding:
      'board.task.create output|kind="created": adds the optional field note, which a strict output decoder refuses',
    name: "output adds an optional field",
  },
  {
    catalog: [
      withOutput({
        anyOf: [
          ...output.anyOf,
          { ...output.anyOf[1], properties: { kind: { const: "queued" } } },
        ],
      }),
    ],
    finding:
      'board.task.create output: adds the union member kind="queued", which a strict output decoder refuses',
    name: "output adds a union member",
  },
  {
    catalog: [
      {
        ...operation,
        error: {
          schema: {
            ...error,
            properties: {
              code: {
                enum: ["conflict", "denied", "not_found"],
                type: "string",
              },
            },
          },
        },
      },
    ],
    finding:
      'board.task.create error.code: admits "denied", which a strict error decoder refuses',
    name: "error admits another code",
  },
  {
    catalog: [
      withInput({
        properties: fields({
          text: { anyOf: [{ type: "string" }, { type: "null" }] },
        }),
      }),
    ],
    finding: "board.task.create input.text: anyOf changes",
    name: "input field turns nullable",
  },
  {
    catalog: [operation],
    finding: `board.task.create input.text: drops or changes the opaque constraint ${textLimit}`,
    locked: twice,
    name: "one of two equal opaque constraints goes",
  },
  {
    catalog: [withOpaque([textLimit, textLimit])],
    finding: `board.task.create input.text: adds the opaque constraint ${textLimit}`,
    name: "a second equal opaque constraint on an existing field",
  },
  {
    catalog: [withOpaque([textLimit, 8192])],
    finding:
      "board.task.create input.text: x-maia-opaque is not a sorted list of labels",
    name: "opaque entry that is not a label",
  },
  {
    catalog: [labeled("a.b", { type: "string" }, ["ASCII only"])],
    finding:
      "board.task.create input.a.b: adds the opaque constraint ASCII only",
    name: "opaque constraint on an existing dotted field",
  },
  {
    catalog: [withOpaque([textLimit, "a unique ID"])],
    finding:
      "board.task.create input.text: x-maia-opaque is not a sorted list of labels",
    name: "unsorted opaque entries",
  },
  {
    catalog: [
      withInput({
        properties: fields({
          labels: {
            ...input.properties.labels,
            properties: { count: { type: "number" } },
          },
        }),
      }),
    ],
    finding:
      "board.task.create input.labels: adds the optional field count to an object that admitted any other key",
    name: "optional field added to a record",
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
    catalog: [labeled("note", { type: "string" }, ["a one-line note"])],
    finding: "board.task.create input: adds the optional field note",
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
  {
    catalog: [
      withOutput({
        anyOf: output.anyOf,
        description: "what the board answers",
      }),
    ],
    finding: "board.task.create output: changes annotations only",
    name: "output annotation",
  },
];

/** @param {string} text */
const digestOf = (text) =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

/**
 * Lock files and a manifest that vouches for each of them.
 * @param {ReadonlyArray<LockFile>} files
 */
const vouched = (files) => ({
  files,
  manifest: JSON.stringify({
    schemaVersion: CATALOG_LOCK_SCHEMA_VERSION,
    shards: Object.fromEntries(
      files.map(({ name, text }) => [name, digestOf(text)]),
    ),
  }),
});

/** @param {Shard} shard @param {Readonly<Record<string, unknown>>} change */
const shardFile = (shard, change) =>
  serializeLock([{ ...shard, ...change }]).files;

const [board] = shards;
assert.ok(board);
const lock = serializeLock(shards);

/** Each case: lock files and the problem `--check` must report. */
const lockCases = [
  {
    finding: "shard-01/board.lock.json: manifest.json lists it, but it is gone",
    lock: { ...lock, files: [] },
    name: "deleted shard",
  },
  {
    finding: "shard-01/bogus.lock.json: manifest.json does not list it",
    lock: {
      ...lock,
      files: [...lock.files, { name: "shard-01/bogus.lock.json", text: "{}" }],
    },
    name: "unknown shard in a shard folder",
  },
  {
    finding: "bogus.lock.json: manifest.json does not list it",
    lock: {
      ...lock,
      files: [...lock.files, { name: "bogus.lock.json", text: "{}" }],
    },
    name: "unknown shard outside every shard folder",
  },
  {
    finding: "shard-01/empty.lock.json: it locks no operation",
    lock: serializeLock([
      ...shards,
      { ...board, domain: "empty", operations: [], schemas: {} },
    ]),
    name: "empty shard",
  },
  {
    finding: "shard-01/other.lock.json: it holds the domain board",
    lock: vouched(
      shardFile(board, {}).map(({ text }) => ({
        name: "shard-01/other.lock.json",
        text,
      })),
    ),
    name: "file name and domain differ",
  },
  {
    finding: "board.task.create: 2 shards lock it",
    lock: serializeLock([...shards, { ...board, domain: "copy" }]),
    name: "operation in two shards",
  },
  {
    finding:
      "shard-01/board.lock.json: its text does not match the digest manifest.json records; run --write",
    lock: {
      ...lock,
      files: lock.files.map(({ name, text }) => ({
        name,
        text: text.replace('"since": "', '"since": "x'),
      })),
    },
    name: "edited shard",
  },
];

void test("stores each schema once by digest and a repeated subtree once more", () => {
  assert.equal(board.operations[0]?.since, version);
  assert.match(
    JSON.stringify(board.schemas),
    /"\$ref":"#\/schemas\/[\da-f]{12}"/u,
  );
  assert.deepEqual(check([operation]), { additive: [], breaking: [], exit: 0 });
});

void test("writes each stored schema on one line beside pretty-printed operations", () => {
  const [file] = lock.files;
  assert.equal(file?.name, "shard-01/board.lock.json");
  const text = file.text;
  assert.deepEqual(JSON.parse(text), board);
  const schemaLines = text
    .split("\n")
    .filter((line) => /^ {4}"[^"]+": \{/u.test(line));
  assert.equal(schemaLines.length, Object.keys(board.schemas).length);
  assert.match(text, /\n {6}"id": "board\.task\.create",\n/u);
  assert.deepEqual(checkLock(lock, [operation]), {
    additive: [],
    breaking: [],
  });
});

/** @param {number} count */
const domainsOf = (count) =>
  Array.from(
    { length: count },
    (_, index) => `domain-${String(index).padStart(2, "0")}`,
  );

/** @param {string} name */
const folderOf = (name) => name.slice(0, name.indexOf("/"));

void test("places the sorted domains ten to a shard folder, in whatever order they come", () => {
  const domains = domainsOf(25);
  const place = placementOf(domains);
  const names = domains.map(place);
  assert.deepEqual(names, domains.map(placementOf(domains.toReversed())));
  assert.equal(names[0], "shard-01/domain-00.lock.json");
  assert.equal(names[24], "shard-03/domain-24.lock.json");
  const folders = [...new Set(names.map(folderOf))];
  assert.deepEqual(
    folders.map(
      (folder) => names.filter((name) => folderOf(name) === folder).length,
    ),
    [shardCapacity, shardCapacity, 5],
  );
});

void test("names every shard file of a large registry in the manifest, within the capacity", () => {
  const large = serializeLock(
    domainsOf(25).map((domain) => ({ ...board, domain })),
  );
  const names = large.files.map(({ name }) => name);
  /** @type {{ shards: Record<string, string> }} */
  const manifest = JSON.parse(large.manifest ?? "{}");
  assert.deepEqual(Object.keys(manifest.shards), names);
  new Set(names.map(folderOf)).forEach((folder) => {
    assert.ok(
      names.filter((name) => folderOf(name) === folder).length <= shardCapacity,
      folder,
    );
  });
});

/** @param {string} root @param {Lock} written */
const writeTo = (root, { files, manifest }) => {
  [...files, { name: "manifest.json", text: manifest ?? "" }].forEach(
    ({ name, text }) => {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    },
  );
};

/** @param {(root: string) => void} body */
const inFolder = (body) => {
  const root = mkdtempSync(join(tmpdir(), "catalog-lock-"));
  try {
    body(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("reads every lock file in any folder, and the manifest at the root", () => {
  inFolder((root) => {
    writeTo(root, {
      files: [
        { name: "a.lock.json", text: "1" },
        { name: "shard-01/b.lock.json", text: "2" },
        { name: "shard-01/notes.txt", text: "x" },
        { name: "shard-02/deeper/c.lock.json", text: "3" },
      ],
      manifest: "{}",
    });
    const found = readLock(root);
    assert.deepEqual(
      found.files.map(({ name }) => name),
      ["a.lock.json", "shard-01/b.lock.json", "shard-02/deeper/c.lock.json"],
    );
    assert.equal(found.manifest, "{}");
  });
});

void test("refuses a stray file and a hand-edited lock read from the shard folders", () => {
  inFolder((root) => {
    writeTo(root, lock);
    const lockPath = join(root, "shard-01/board.lock.json");
    assert.deepEqual(checkLock(readLock(root), [operation]).breaking, []);
    writeFileSync(join(root, "shard-01/stray.lock.json"), "{}");
    assert.deepEqual(checkLock(readLock(root), [operation]).breaking, [
      "shard-01/stray.lock.json: manifest.json does not list it",
    ]);
    rmSync(join(root, "shard-01/stray.lock.json"));
    writeFileSync(
      lockPath,
      readFileSync(lockPath, "utf8").replace('"since": "', '"since": "x'),
    );
    assert.deepEqual(checkLock(readLock(root), [operation]).breaking, [
      "shard-01/board.lock.json: its text does not match the digest manifest.json records; run --write",
    ]);
  });
});

void test("keeps the version an operation entered the lock under", () => {
  const [entry] = board.operations;
  assert.ok(entry);
  const [rewritten] = buildShards(
    [operation],
    new Map([[entry.id, entry]]),
    "maia.protocol/v2",
  );
  assert.equal(rewritten?.operations[0]?.since, version);
});

breakingCases.forEach(({ catalog, finding, locked, name }) => {
  void test(`exits 1 on a breaking change: ${name}`, () => {
    const result = check(catalog, locked);
    assert.equal(result.exit, 1);
    assert.ok(result.breaking.includes(finding), result.breaking.join("; "));
  });
});

additiveCases.forEach(({ catalog, finding, name }) => {
  void test(`exits 0 on an additive change and names it: ${name}`, () => {
    const result = check(catalog);
    assert.deepEqual(result.breaking, []);
    assert.equal(result.exit, 0);
    assert.ok(result.additive.includes(finding), result.additive.join("; "));
  });
});

lockCases.forEach(({ finding, lock: files, name }) => {
  void test(`exits 1 on a lock file the manifest does not vouch for: ${name}`, () => {
    const findings = checkLock(files, [operation]);
    assert.equal(exitCodeOf(findings), 1);
    assert.ok(
      findings.breaking.includes(finding),
      findings.breaking.join("; "),
    );
  });
});

void test("refuses a lock without a manifest", () => {
  assert.throws(
    () => checkLock({ ...lock, manifest: undefined }, [operation]),
    /manifest\.json is missing; run --write/u,
  );
});

void test("refuses a manifest that lists no shard", () => {
  const empty = JSON.stringify({
    schemaVersion: CATALOG_LOCK_SCHEMA_VERSION,
    shards: {},
  });
  assert.throws(
    () => checkLock({ files: [], manifest: empty }, []),
    /manifest\.json lists no shard; run --write/u,
  );
});

/** @param {ReadonlyArray<string>} labels @param {string} type */
const member = (labels, type) =>
  labels.length === 0 ? { type } : { type, "x-maia-opaque": labels };

void test("breaks when a label moves to another union member", () => {
  const found = compareSchemas(
    { anyOf: [member(["a unique ID"], "string"), member([], "number")] },
    { anyOf: [member([], "string"), member(["a unique ID"], "number")] },
    "x",
  );
  assert.deepEqual(found.breaking, [
    'x: drops the union member {"type":"string","x-maia-opaque":["a unique ID"]}',
    'x: drops the union member {"type":"number"}',
  ]);
});

void test("refuses a stored schema no operation reaches and a since that names no version", () => {
  assert.throws(
    () =>
      checkLock(
        vouched(shardFile(board, { schemas: { ...board.schemas, abc: {} } })),
        [operation],
      ),
    /no operation reaches the stored schema abc; run --write/u,
  );
  const operations = board.operations.map((entry) => ({
    ...entry,
    since: "later",
  }));
  assert.throws(
    () => checkLock(vouched(shardFile(board, { operations })), [operation]),
    /board\.task\.create names no protocol version as since/u,
  );
});

void test("fails closed on a schema the exporter cannot write", () => {
  const failed = { failure: "it holds a $ref, which the lock cannot compare" };
  const result = check([{ ...operation, input: failed }]);
  assert.equal(result.exit, 1);
  assert.deepEqual(result.breaking, [
    "board.task.create input: its JSON Schema cannot be exported (it holds a $ref, which the lock cannot compare), so no change to it can be classified",
  ]);
  assert.throws(
    () => buildShards([{ ...operation, input: failed }], new Map(), version),
    /board\.task\.create input JSON Schema cannot be exported/u,
  );
});

void test("refuses a lock whose stored schema no longer matches its digest", () => {
  const digest = board.operations[0]?.input ?? "";
  const tampered = {
    ...board,
    schemas: { ...board.schemas, [digest]: { type: "object" } },
  };
  assert.throws(
    () => checkCatalog([tampered], [operation]),
    /does not match its digest; run --write/u,
  );
});

/** @type {ReadonlyArray<readonly [name: string, before: unknown, after: unknown, finding: string]>} */
const schemaCases = [
  [
    "tightened bound",
    { maxLength: 64, type: "string" },
    { maxLength: 32, type: "string" },
    "x: maxLength changes",
  ],
  [
    "tightened bound in a literal branch",
    { anyOf: [{ const: "a", maxLength: 10 }, { const: "b" }] },
    { anyOf: [{ const: "a", maxLength: 1 }, { const: "b" }] },
    "x|member: maxLength changes",
  ],
  [
    "literal branch type",
    {
      anyOf: [
        { const: "a", type: "string" },
        { const: "b", type: "string" },
      ],
    },
    {
      anyOf: [
        { const: "a", type: "string" },
        { const: "b", type: "number" },
      ],
    },
    "x|member: type changes",
  ],
  [
    "changed default",
    { default: "a", type: "string" },
    { default: "b", type: "string" },
    "x: default changes",
  ],
  [
    "a null branch listed twice",
    { anyOf: [{ type: "string" }, { type: "null" }] },
    { anyOf: [{ type: "string" }, { type: "null" }, { type: "null" }] },
    'x: changes how often it lists the union member {"type":"null"}',
  ],
  [
    "a repeated null branch listed once",
    { anyOf: [{ type: "string" }, { type: "null" }, { type: "null" }] },
    { anyOf: [{ type: "string" }, { type: "null" }] },
    'x: changes how often it lists the union member {"type":"null"}',
  ],
  [
    "a widened exclusion",
    { not: { enum: ["a"] }, type: "string" },
    { not: { enum: ["a", "b"] }, type: "string" },
    "x: not changes",
  ],
  [
    "a widened condition",
    { if: { enum: ["a"] }, type: "string" },
    { if: { enum: ["a", "b"] }, type: "string" },
    "x: if changes",
  ],
  [
    "an opaque label that is not a list",
    { type: "string" },
    { type: "string", "x-maia-opaque": "a unique ID" },
    "x: x-maia-opaque is not a sorted list of labels",
  ],
  [
    "an empty opaque list",
    { type: "string" },
    { type: "string", "x-maia-opaque": [] },
    "x: x-maia-opaque is not a sorted list of labels",
  ],
  [
    "a locked opaque label that is not a list",
    { type: "string", "x-maia-opaque": "a unique ID" },
    { type: "string" },
    "x: x-maia-opaque is not a sorted list of labels",
  ],
];

schemaCases.forEach(([name, before, after, finding]) => {
  void test(`breaks on a change it cannot prove additive: ${name}`, () => {
    assert.deepEqual(compareSchemas(before, after, "x"), {
      additive: [],
      breaking: [finding],
    });
  });
});

void test("ignores an annotation", () => {
  assert.deepEqual(
    compareSchemas(
      { description: "a", type: "string" },
      { description: "b", type: "string" },
      "x",
    ),
    { additive: [], breaking: [] },
  );
});
