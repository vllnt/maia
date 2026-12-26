import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeTestCli } from "../../../testing/cli.js";
import {
  exactReference,
  scriptedCall,
} from "../../../testing/scripted-node.js";
import { createIo, makeDependencies } from "../testing/dependencies.js";
import { definitionRef, receipt, session } from "../testing/sessions.js";

void test("preserves pinned selection and returned definition metadata", async () => {
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        assert.deepEqual(input, {
          commandId: receipt.commandId,
          definitionRef,
          workspaceId: session.workspaceId,
        });
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session: { ...session, agentDefinitionRef: definitionRef },
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--agent-definition",
        definitionRef.key,
        "--agent-definition-version",
        definitionRef.version,
        "--agent-definition-digest",
        definitionRef.contentDigest,
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(
    JSON.parse(capture.stdout.join("")).result.result.agentDefinitionRef,
    definitionRef,
  );
  assert.deepEqual(capture.stderr, []);
});

void test("lets the Node pick the account for an executor kind", async () => {
  const capture = createIo();
  const executor = {
    connectionId: "connection_codex_2",
    kind: "codex-cli",
  } as const;
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        assert.deepEqual(input, {
          commandId: receipt.commandId,
          executor: "codex-cli",
          workspaceId: session.workspaceId,
        });
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session: { ...session, executor },
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--harness",
        "codex-cli",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(
    JSON.parse(capture.stdout.join("")).result.result.executor,
    executor,
  );
  const text = createIo();
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--harness",
        "codex-cli",
      ],
      "0.0.0",
      text.io,
    ),
    0,
  );
  assert.equal(
    text.stdout.join(""),
    `session: ${session.id}\naccount: connection_codex_2\naccess:  read-only (no worktree: create with --base to write)\nnext: maia session start ${session.id} --expected-revision 1\n`,
  );
  await Effect.runPromise(
    Effect.forEach(
      [
        ["--harness", "Gemini CLI"],
        ["--harness", "pi", "--model", "gpt-5"],
        [
          "--harness",
          "codex-cli",
          ...[
            ["--agent-definition", definitionRef.key],
            ["--agent-definition-version", definitionRef.version],
            ["--agent-definition-digest", definitionRef.contentDigest],
          ].flat(),
        ],
      ],
      (options) =>
        Effect.gen(function* () {
          const refused = createIo();
          const exitCode = yield* Effect.promise(() =>
            makeTestCli(makeDependencies())(
              [
                "session",
                "create",
                "--workspace",
                session.workspaceId,
                ...options,
                "--json",
              ],
              "0.0.0",
              refused.io,
            ),
          );
          assert.equal(exitCode, 64);
          assert.deepEqual(refused.stdout, []);
        }),
    ),
  );
});

void test("passes a well-formed executor id to the Node, which decides whether it is registered", async () => {
  const capture = createIo();
  const sent: unknown[] = [];
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        sent.push(input);
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session,
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--harness",
        "test-echo",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(sent, [
    {
      commandId: receipt.commandId,
      executor: "test-echo",
      workspaceId: session.workspaceId,
    },
  ]);
});

/** Creates a Session on the connection a person names. */
const createOnConnection = (connection: string) => [
  "session",
  "create",
  "--workspace",
  session.workspaceId,
  "--connection",
  connection,
  "--json",
];

void test("session create --connection takes an account's name and sends its ID", async () => {
  const created: unknown[] = [];
  const resolved: unknown[] = [];
  const call = scriptedCall((payload) => {
    const exact = JSON.stringify(payload).includes('"kind":"workspace"')
      ? exactReference(payload)
      : undefined;
    if (exact !== undefined) return exact;
    resolved.push(payload);
    return JSON.stringify(payload).includes('"vercel"')
      ? {
          ok: true,
          result: {
            id: "connection_vercel",
            kind: "connection",
            label: "vercel",
            match: "name",
            method: "reference.resolve",
            outcome: "resolved",
          },
        }
      : {
          error: {
            code: "resource_not_found",
            message: "No Connection matches 'nobody'.",
            retryable: false,
          },
          ok: false,
        };
  });
  const cli = makeTestCli(
    makeDependencies({
      call,
      createSession: (input) => {
        created.push(input.connectionId);
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session,
          },
        });
      },
    }),
  );
  const named = createIo();
  assert.equal(await cli(createOnConnection("vercel"), "0.0.0", named.io), 0);
  assert.deepEqual(JSON.parse(named.stdout.join("")).resolved, [
    {
      argument: "--connection",
      id: "connection_vercel",
      kind: "connection",
      label: "vercel",
      match: "name",
      reference: "vercel",
    },
  ]);
  const unknown = createIo();
  assert.equal(
    await cli(createOnConnection("nobody"), "0.0.0", unknown.io),
    66,
  );
  assert.match(unknown.stderr.join(""), /No Connection matches 'nobody'/u);
  assert.deepEqual(created, ["connection_vercel"]);
  assert.deepEqual(resolved, [
    {
      method: "reference.resolve",
      parameters: { kind: "connection", reference: "vercel" },
    },
    {
      method: "reference.resolve",
      parameters: { kind: "connection", reference: "nobody" },
    },
  ]);
});
