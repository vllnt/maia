import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Ref } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import {
  absentNodeConnector,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const create = {
  commandId: "command_01",
  containerId: "container_01",
  expectedContainerRevision: "1",
  name: "Notes",
};
const rename = {
  commandId: "command_02",
  containerId: "container_01",
  expectedRevision: "1",
  name: "Renamed",
  projectId: "project_01",
};
const lifecycle = {
  commandId: "command_03",
  expectedRevision: "1",
  projectId: "project_01",
};
const confirmation = {
  inputDigest: `sha256:${"a".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-08-21T00:01:00.000Z",
  issuedAt: "2026-08-21T00:00:00.000Z",
};
const project = {
  createdAt: issued.issuedAt,
  id: "project_01",
  name: "Notes",
  revision: "1",
  schemaVersion: 1,
  updatedAt: issued.issuedAt,
};
const receipt = {
  actorId: issued.actorId,
  aggregateRevision: "1",
  commandId: create.commandId,
  createdAt: issued.issuedAt,
  eventCursor: "1",
  method: "project.create.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: project.id, type: "project" },
  updatedAt: issued.issuedAt,
};
/** The two-phase leaf for a retired `<verb>-preview` or `<verb>-confirm` action. */
const argumentsOf = (action: string): readonly string[] =>
  action.endsWith("preview")
    ? [action.split("-")[0] ?? "", "--input-stdin", "--dry-run"]
    : [action.split("-")[0] ?? "", "--confirm-stdin"];

const cases = [
  {
    action: "create-preview",
    input: create,
    operation: "previewProjectCreate",
    result: {
      ...create,
      ...issued,
      method: "project.create.preview",
      projectId: project.id,
    },
  },
  {
    action: "rename-preview",
    input: rename,
    operation: "previewProjectRename",
    result: { ...rename, ...issued, method: "project.rename.preview" },
  },
  {
    action: "create-confirm",
    input: { ...create, ...confirmation },
    operation: "confirmProjectCreate",
    result: {
      actorId: issued.actorId,
      commandId: create.commandId,
      containerId: create.containerId,
      containerRevision: "2",
      delivery: "new",
      expectedContainerRevision: "1",
      inputDigest: confirmation.inputDigest,
      method: "project.create.confirm",
      project,
      receipt,
    },
  },
  {
    action: "rename-confirm",
    input: { ...rename, ...confirmation },
    operation: "confirmProjectRename",
    result: {
      actorId: issued.actorId,
      commandId: rename.commandId,
      containerId: rename.containerId,
      delivery: "new",
      expectedRevision: "1",
      inputDigest: confirmation.inputDigest,
      method: "project.rename.confirm",
      project: { ...project, name: rename.name, revision: "2" },
      receipt: {
        ...receipt,
        aggregateRevision: "2",
        commandId: rename.commandId,
        method: "project.rename.confirm",
      },
    },
  },
  ...(["archive", "restore"] as const).flatMap((verb) => {
    const archivedAt =
      verb === "archive" ? { archivedAt: issued.issuedAt } : {};
    return [
      {
        action: `${verb}-preview`,
        input: lifecycle,
        operation:
          verb === "archive"
            ? "previewProjectArchive"
            : "previewProjectRestore",
        result: {
          ...lifecycle,
          ...issued,
          method: `project.${verb}.preview`,
          name: project.name,
        },
      },
      {
        action: `${verb}-confirm`,
        input: { ...lifecycle, ...confirmation },
        operation:
          verb === "archive"
            ? "confirmProjectArchive"
            : "confirmProjectRestore",
        result: {
          actorId: issued.actorId,
          commandId: lifecycle.commandId,
          delivery: "new",
          expectedRevision: "1",
          inputDigest: confirmation.inputDigest,
          method: `project.${verb}.confirm`,
          project: { ...project, ...archivedAt, revision: "2" },
          receipt: {
            ...receipt,
            aggregateRevision: "2",
            commandId: lifecycle.commandId,
            method: `project.${verb}.confirm`,
          },
        },
      },
    ];
  }),
] as const;
const capture = (input: unknown) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: (request) =>
      Effect.sync(() => {
        assert.ok(
          [
            '{"label":"preview","maxBytes":65536,"maxChunks":256}',
            '{"label":"Project input","maxBytes":8192,"maxChunks":32}',
          ].includes(JSON.stringify(request)),
        );
        return JSON.stringify(input);
      }),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

cases.forEach((entry) => {
  void test(`Project ${entry.action} uses exactly one operation; text never leaks proof`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.forEach([true, false], (json) =>
          Effect.gen(function* () {
            const output = capture(entry.input);
            const requests: unknown[] = [];
            const cli = makeCli(
              scriptedDependencies(
                scriptedConnector(
                  scriptedConnection(
                    scriptedTransport(
                      () => ({ ok: true, result: entry.result }),
                      requests,
                    ),
                  ),
                ),
              ),
            );
            assert.equal(
              yield* cli(
                [
                  ...(json ? ["--json"] : []),
                  "project",
                  ...argumentsOf(entry.action),
                ],
                "0.0.0",
                output.io,
              ),
              0,
            );
            assert.deepEqual(requests, [
              { method: entry.result.method, parameters: entry.input },
            ]);
            assert.deepEqual(output.stderr, []);
            if (json)
              assert.deepEqual(JSON.parse(output.stdout.join("")), {
                ok: true,
                result: { command: entry.result.method, result: entry.result },
              });
            else
              assert.equal(
                output.stdout.join("").includes(confirmation.proof),
                false,
              );
          }),
        );
      }),
    ));
});

void test("Project rejects shortcuts, forged fields, entire previews, missing fences and malformed stdin before transport", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const invalid = [
        { args: ["create", "--confirm-stdin", "--yes"], input: create },
        { args: ["create", "--dry-run"], input: create },
        {
          args: ["rename", "--input-stdin", "--dry-run", "extra"],
          input: rename,
        },
        {
          args: ["create", "--input-stdin", "--dry-run"],
          input: { ...create, projectId: "project_forged" },
        },
        {
          args: ["create", "--input-stdin", "--dry-run"],
          input: { ...create, expectedContainerRevision: "0" },
        },
        { args: ["create", "--confirm-stdin"], input: cases[0].result },
        {
          args: ["rename", "--confirm-stdin"],
          input: { ...rename, ...confirmation, actorId: "actor_forged" },
        },
      ];
      yield* Effect.forEach(invalid, (entry) =>
        Effect.gen(function* () {
          const output = capture(entry.input);
          assert.equal(
            yield* makeCli({} as CliDependencies)(
              ["--json", "project", ...entry.args],
              "0.0.0",
              output.io,
            ),
            64,
          );
          assert.deepEqual(output.stdout, []);
          assert.equal(
            output.stderr.join("").includes(confirmation.proof),
            false,
          );
        }),
      );
    }),
  ));

void test("Project error projection hides diagnostics and binds ambiguous recovery to input", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = capture({ ...create, ...confirmation });
      const cli = makeCli(
        scriptedDependencies(absentNodeConnector, {
          confirmProjectCreate: () =>
            Effect.succeed({
              error: {
                code: "outcome_unknown",
                message: confirmation.proof,
                retryable: false,
              },
              ok: false,
              recovery: { commandId: "forged" },
            }),
        }),
      );
      assert.equal(
        yield* cli(
          ["--json", "project", "create", "--confirm-stdin"],
          "0.0.0",
          output.io,
        ),
        76,
      );
      assert.deepEqual(JSON.parse(output.stderr.join("")), {
        error: {
          code: "outcome_unknown",
          message: "Project operation failed.",
          retryable: false,
        },
        ok: false,
        recovery: { commandId: create.commandId },
      });
      assert.deepEqual(output.stdout, []);
    }),
  ));

void test("Project archive shows the Node's refusal naming the live Sessions; rename keeps the generic text", () =>
  Effect.runPromise(
    Effect.forEach(
      [
        ["archive", "Project has Sessions that have not ended: session_01."],
        ["rename", "Project operation failed."],
      ] as const,
      ([verb, expected]) =>
        Effect.gen(function* () {
          const output = capture(verb === "archive" ? lifecycle : rename);
          const cli = makeCli(
            scriptedDependencies(
              scriptedConnector(
                scriptedConnection(
                  scriptedTransport(() => ({
                    error: {
                      code: "storage_conflict",
                      message:
                        "Project has Sessions that have not ended: session_01.",
                      retryable: false,
                    },
                    ok: false,
                  })),
                ),
              ),
            ),
          );
          assert.equal(
            yield* cli(
              ["--json", "project", verb, "--input-stdin", "--dry-run"],
              "0.0.0",
              output.io,
            ),
            70,
          );
          assert.deepEqual(JSON.parse(output.stderr.join("")), {
            error: {
              code: "storage_conflict",
              message: expected,
              retryable: false,
            },
            ok: false,
          });
        }),
      { discard: true },
    ),
  ));

void test("Project archive and restore --yes confirm with exactly the digest and proof their preview gave", () =>
  Effect.runPromise(
    Effect.forEach(
      cases.filter(({ action }) => /^(?:archive|restore)-/u.test(action)),
      (entry) =>
        Effect.gen(function* () {
          if (!entry.action.endsWith("preview")) return;
          const verb = entry.action.split("-")[0] ?? "";
          const confirm = cases.find(
            ({ action }) => action === `${verb}-confirm`,
          );
          const output = capture(lifecycle);
          const requests: unknown[] = [];
          const cli = makeCli(
            scriptedDependencies(
              scriptedConnector(
                scriptedConnection(
                  scriptedTransport(
                    () => ({
                      ok: true,
                      result:
                        requests.length === 1 ? entry.result : confirm?.result,
                    }),
                    requests,
                  ),
                ),
              ),
            ),
          );
          assert.equal(
            yield* cli(
              ["--json", "project", verb, "--input-stdin", "--yes"],
              "0.0.0",
              output.io,
            ),
            0,
          );
          assert.deepEqual(requests, [
            { method: `project.${verb}.preview`, parameters: lifecycle },
            {
              method: `project.${verb}.confirm`,
              parameters: { ...lifecycle, ...confirmation },
            },
          ]);
        }),
      { discard: true },
    ),
  ));

void test("Project committed-but-invalid acknowledgements preserve exact command recovery", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        cases.filter((entry) => entry.action.endsWith("confirm")),
        (entry) =>
          Effect.gen(function* () {
            const commits = yield* Ref.make<readonly unknown[]>([]);
            const transport = scriptedTransport(() => {
              Effect.runSync(
                Ref.update(commits, (values) => [...values, entry.result]),
              );
              return {
                ok: true,
                result: { ...entry.result, containerId: "container_other" },
              };
            });
            const output = capture(entry.input);
            const cli = makeCli(
              scriptedDependencies(
                scriptedConnector(scriptedConnection(transport)),
              ),
            );
            assert.equal(
              yield* cli(
                ["--json", "project", ...argumentsOf(entry.action)],
                "0.0.0",
                output.io,
              ),
              76,
            );
            assert.deepEqual(yield* Ref.get(commits), [entry.result]);
            assert.deepEqual(JSON.parse(output.stderr.join("")), {
              error: {
                code: "outcome_unknown",
                message: "Project operation failed.",
                retryable: false,
              },
              ok: false,
              recovery: { commandId: entry.input.commandId },
            });
            assert.deepEqual(output.stdout, []);
          }),
      );
    }),
  ));

void test("Project stdin and SDK failures never reflect raw causes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(["json", "stdin", "sdk"], (failure) =>
        Effect.gen(function* () {
          const output = capture(create);
          const cli = makeCli(
            scriptedDependencies(absentNodeConnector, {
              previewProjectCreate: () =>
                Effect.die(new Error(confirmation.proof)),
            }),
          );
          const io = {
            ...output.io,
            ...(failure === "json" ? { stdin: () => Effect.succeed("{") } : {}),
            ...(failure === "stdin"
              ? {
                  stdin: () => Effect.die(new Error(confirmation.proof)),
                }
              : {}),
          };
          assert.equal(
            yield* cli(
              ["--json", "project", "create", "--input-stdin", "--dry-run"],
              "0.0.0",
              io,
            ),
            failure === "sdk" ? 70 : 64,
          );
          assert.equal(
            output.stderr.join("").includes(confirmation.proof),
            false,
          );
          assert.deepEqual(output.stdout, []);
        }),
      );
    }),
  ));
