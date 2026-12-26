import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliNodeConnector } from "../local-node/index.js";
import { NODE_STATUS } from "../testing/node-status.js";

import { MIGRATION } from "./testing/migration-file.js";
import {
  BUILD,
  DIGEST,
  field,
  FULL,
  HASH,
  keysOf,
  MANAGED,
  MEMORY_REASON,
  plan,
  READS,
  remoteNode,
  REVIEWER,
  root,
  type Run,
  runPlan,
  SKILLS_REASON,
  written,
} from "./testing/node.js";

/** The reads of a plan whose agents name no model: it reads no Connection. */
const UNMODELLED = READS.filter((method) => !method.startsWith("connection."));

void test("sends the Node reads and nothing else, whatever it holds", async () => {
  const runs = await Promise.all([
    plan(MIGRATION),
    plan(MANAGED, { held: FULL }),
    plan(MANAGED, { flags: ["--node", BUILD.name], held: FULL }),
    plan({ origin: MIGRATION.origin, schema: "maia.migration/v1" }),
  ]);
  assert.deepEqual(
    runs.map(({ code }) => code),
    [0, 0, 0, 0],
  );
  assert.deepEqual(
    runs.map(({ methods }) => [...new Set(methods)].toSorted()),
    [
      [
        "discovery.sessions.list",
        "migration.plan.check",
        "node.remote.list",
        "project.list",
        "receipt.get",
      ],
      UNMODELLED,
      UNMODELLED.filter((method) => method !== "node.remote.list"),
      [],
    ],
  );
});

const digestOf = (run: Run): unknown => field(written(run), "digest");

void test("gives the same digest for the same file and Node, and another when the file, what the Node holds or the Node changes", async () => {
  const [first, second, edited, fuller, remote, restarted] = await Promise.all([
    plan(MIGRATION),
    plan(MIGRATION),
    plan({
      ...MIGRATION,
      routines: [{ ...DIGEST, prompt: "Summarise the open pull requests." }],
    }),
    plan(MIGRATION, { held: FULL }),
    plan(MIGRATION, {
      flags: ["--node", BUILD.name],
      held: { nodes: [remoteNode(BUILD.name)] },
    }),
    plan(MIGRATION, { held: { instanceId: "instance_cli_status_02" } }),
  ]);
  assert.match(String(digestOf(first)), HASH);
  assert.equal(second.stdout, first.stdout);
  assert.equal(
    new Set([first, edited, fuller, remote, restarted].map(digestOf)).size,
    5,
  );
});

const sha256 = (text: string): string =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** A value as JSON with its keys sorted at every depth, written apart from the command's own code. */
const sortedJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${sortedJson(field(value, key))}`)
    .join(",")}}`;
};

/** The same value with the keys of every object in the opposite order. */
const reversed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reversed);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toReversed()
      .map(([key, nested]) => [key, reversed(nested)]),
  );
};

/** The content hash the plan printed for one item of a class. */
const hashIn = (run: Run, kind: string, sourceId: string): unknown => {
  const items = field(field(field(written(run), "classes"), kind), "items");
  return Array.isArray(items)
    ? field(
        items.find((entry: unknown) => field(entry, "sourceId") === sourceId),
        "contentHash",
      )
    : undefined;
};

void test("hashes an item as its JSON with sorted keys, so any key order of the file gives the same plan", async () => {
  const [run, reordered] = await Promise.all([
    plan(MIGRATION),
    plan(reversed(MIGRATION)),
  ]);
  assert.notEqual(
    JSON.stringify(reversed(MIGRATION)),
    JSON.stringify(MIGRATION),
  );
  assert.equal(reordered.stdout, run.stdout);
  assert.equal(
    hashIn(run, "projects", "project-lantern"),
    sha256(
      '{"name":"Lantern","remote":"https://git.example.com/studio/lantern.git","sourceId":"project-lantern"}',
    ),
  );
});

void test("an agent's hash leaves its memory out, and each memory entry has its own", async () => {
  const remembered = {
    ...MIGRATION,
    agents: [
      {
        ...REVIEWER,
        memory: [
          { ...REVIEWER.memory[0], text: "The team merges on Fridays." },
        ],
      },
    ],
  };
  const [run, edited] = await Promise.all([plan(MIGRATION), plan(remembered)]);
  const persona = sha256(
    '{"executor":"codex-cli","instructions":"Review each pull request for correctness.","name":"Reviewer","project":"project-orchard","sourceId":"agent-reviewer"}',
  );
  assert.deepEqual(
    [run, edited].map((plan_) => hashIn(plan_, "agents", "agent-reviewer")),
    [persona, persona],
  );
  assert.deepEqual(
    [run, edited].map((plan_) =>
      hashIn(plan_, "memory", "agent-reviewer/note-1"),
    ),
    [
      sha256(
        '{"createdAt":"2026-10-01T09:00:00Z","sourceId":"note-1","text":"The team merges on green checks."}',
      ),
      sha256(
        '{"createdAt":"2026-10-01T09:00:00Z","sourceId":"note-1","text":"The team merges on Fridays."}',
      ),
    ],
  );
  assert.notEqual(digestOf(edited), digestOf(run));
});

void test("the digest covers a hash of the whole file, the Node's identity and the forecast", async () => {
  const run = await plan(MIGRATION, { held: FULL });
  const result = written(run);
  const body = {
    classes: field(result, "classes"),
    fileHash: field(result, "fileHash"),
    node: field(result, "node"),
    schema: field(result, "schema"),
  };
  assert.equal(body.fileHash, sha256(sortedJson(MIGRATION)));
  assert.deepEqual(keysOf(result), [...Object.keys(body), "digest"].toSorted());
  assert.equal(field(result, "digest"), sha256(sortedJson(body)));
  assert.equal(/[A-Z]{2,4}-\d+[a-z]?\b/u.test(run.stdout), false);
});

void test("prints a plan for a person: a line per class and item, then the digest and the Node", async () => {
  const run = await plan(MIGRATION, { held: FULL, text: true });
  const lines = run.stdout.trimEnd().split("\n");
  assert.equal(run.code, 0);
  assert.deepEqual(
    lines
      .filter((line) => !line.startsWith("\t"))
      .map((line) => line.split("\t")),
    [
      ["projects", "2", "create 0, refuse 0, exists 1, skip 1"],
      ["sessions", "2", "create 0, refuse 0, exists 1, skip 1"],
      ["agents", "1", "create 0, refuse 0, exists 1, skip 0"],
      ["memory", "1", `not importable yet: ${MEMORY_REASON}`],
      ["routines", "1", "create 0, refuse 0, exists 1, skip 0"],
      ["skills", "1", `not importable yet: ${SKILLS_REASON}`],
      ["hosts", "1", "create 0, refuse 0, exists 1, skip 0"],
      [
        "digest",
        String(digestOf(await plan(MIGRATION, { held: FULL }))),
        "Node local",
        NODE_STATUS.instanceId,
      ],
    ],
  );
  assert.match(
    lines[1] ?? "",
    /^\texists\tproject-orchard\tsha256:[0-9a-f]{64}\tproject_01 by source-id$/u,
  );
  const empty = await plan(MIGRATION, { text: true });
  assert.match(
    empty.stdout.split("\n")[1] ?? "",
    /^\tcreate\tproject-orchard\tsha256:[0-9a-f]{64}\tno match found; the Node may still refuse$/u,
  );
});

void test("never asks a person and never reads standard input", async () => {
  const [closed, person] = await Promise.all([
    plan(MIGRATION),
    plan(MIGRATION, { person: true }),
  ]);
  assert.equal(person.code, 0);
  assert.equal(person.stdout, closed.stdout);
  assert.deepEqual([person.asked, person.read], [[], []]);
});

/** A made-up value with the shape of a key; no output may hold it. */
const KEY = "k9".repeat(20);

void test("refuses an invalid file with code 64, naming the item and field, before any Node call", async () => {
  const run = await plan({
    ...MIGRATION,
    projects: [
      MIGRATION.projects[0],
      { ...MIGRATION.projects[1], credential: { secret: KEY } },
    ],
  });
  assert.equal(run.code, 64);
  assert.equal(run.stdout, "");
  assert.deepEqual(run.methods, []);
  assert.equal(run.stderr.includes(KEY), false);
  assert.equal(run.stderr.trimEnd().split("\n").length, 1);
  assert.deepEqual(field(JSON.parse(run.stderr), "error"), {
    code: "invalid_argument",
    message:
      "The file is not a maia.migration/v1 document: projects 1 credential secret invalid value.",
    retryable: false,
  });
});

void test("refuses a file of another version with code 64, naming the version this CLI reads", async () => {
  const run = await plan({ ...MIGRATION, schema: "maia.migration/v2" });
  assert.deepEqual([run.code, run.stdout, run.methods], [64, "", []]);
  assert.deepEqual(field(JSON.parse(run.stderr), "error"), {
    code: "invalid_argument",
    message:
      "The file is of another version of the format: this CLI reads maia.migration/v1.",
    retryable: false,
  });
});

void test("refuses a missing option, a missing file, text that is not JSON and a file over 1 MiB with code 64", async () => {
  const runs = await Promise.all([
    runPlan([]),
    runPlan(["--from", join(root, "absent.json")]),
    plan(`{"token": "${KEY}"`),
    runPlan(["--from", join(root, "absent.json"), "extra"]),
    plan(`${JSON.stringify(MIGRATION)}${" ".repeat(1024 * 1024)}`),
  ]);
  assert.deepEqual(
    runs.map(({ code, methods, stdout }) => [code, methods, stdout]),
    runs.map(() => [64, [], ""]),
  );
  assert.equal(
    runs.some(({ stderr }) => stderr.includes(KEY)),
    false,
  );
  assert.match(runs[0]?.stderr ?? "", /Option '--from' is required\./u);
  assert.match(runs[1]?.stderr ?? "", /must name a readable JSON file/u);
  assert.match(
    runs[2]?.stderr ?? "",
    /The migration file is not valid JSON\./u,
  );
  assert.match(runs[4]?.stderr ?? "", /must be at most 1048576 bytes\./u);
});

void test("ends with the Node's refusal and its exit code, and prints no plan", async () => {
  const runs = await Promise.all(
    ["project.list", "receipt.get", "discovery.sessions.list"].map((refuses) =>
      plan(MIGRATION, { held: { refuses } }),
    ),
  );
  assert.deepEqual(
    runs.map(({ code, stderr, stdout }) => [
      code,
      stdout,
      field(field(JSON.parse(stderr), "error"), "code"),
    ]),
    runs.map(() => [69, "", "node_unavailable"]),
  );
});

void test("a file with nothing to read still ends with the Node's own answer to the connection", async () => {
  const refused = Object.assign(new Error("Refused."), {
    remoteError: {
      code: "authentication_failed",
      message: "The Node refused this command's identity.",
      retryable: false,
    },
  });
  const connectors: readonly CliNodeConnector[] = [
    () => Effect.fail(refused),
    () => Effect.fail(new Error("No Node in this test.")),
  ];
  const runs = await Promise.all(
    connectors.map((connector) =>
      plan(
        { origin: MIGRATION.origin, schema: MIGRATION.schema },
        { connector },
      ),
    ),
  );
  assert.deepEqual(
    runs.map(({ code, stderr, stdout }) => [
      code,
      stdout,
      field(field(JSON.parse(stderr), "error"), "code"),
    ]),
    [
      [77, "", "authentication_failed"],
      [69, "", "node_unavailable"],
    ],
  );
});
