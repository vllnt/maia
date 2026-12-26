import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeTestCli } from "../../../testing/cli.js";
import { createIo, makeDependencies } from "../testing/dependencies.js";
import { definitionRef, receipt, session } from "../testing/sessions.js";

void test("passes --effort with its executor to Session creation", async () => {
  const capture = createIo();
  const executor = {
    connectionId: "connection_codex_2",
    effort: "ultra",
    kind: "codex-cli",
  } as const;
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        assert.deepEqual(input, {
          commandId: receipt.commandId,
          effort: "ultra",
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
        "--effort",
        "ultra",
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
});

void test("refuses an unsupported or unplaced --effort before transport", async () => {
  const refusals = [
    [
      ["--harness", "claude-code", "--effort", "ultra"],
      /claude-code supports effort low, medium, high, xhigh, max/u,
    ],
    [
      ["--harness", "codex-cli", "--effort", "turbo"],
      /'--effort' must be low, medium, high, xhigh, max or ultra/u,
    ],
    [
      ["--harness", "codex-cli", "--effort", "Medium"],
      /'--effort' must be low, medium, high, xhigh, max or ultra/u,
    ],
    [
      ["--harness", "test-echo", "--effort", "high"],
      /The test-echo executor declares no effort levels\./u,
    ],
    [["--effort", "high"], /'--effort' needs '--connection' or '--harness'/u],
  ] as const;
  const results = await Promise.all(
    refusals.map(async ([options]) => {
      const refused = createIo();
      const exitCode = await makeTestCli(makeDependencies())(
        ["session", "create", "--workspace", session.workspaceId, ...options],
        "0.0.0",
        refused.io,
      );
      return {
        exitCode,
        stderr: refused.stderr.join(""),
        stdout: refused.stdout,
      };
    }),
  );
  results.forEach((result, index) => {
    assert.equal(result.exitCode, 64);
    assert.deepEqual(result.stdout, []);
    assert.match(result.stderr, refusals[index]?.[1] ?? /unreachable/u);
  });
});

void test("passes --model and --effort with a vendor executor kind to Session creation", async () => {
  const created = await Promise.all(
    (["claude-code", "codex-cli"] as const).map(async (kind) => {
      const capture = createIo();
      const seen: unknown[] = [];
      const executor = {
        connectionId: "connection_vendor",
        effort: "xhigh",
        kind,
        model: "vendor/model-1.5",
      } as const;
      const cli = makeTestCli(
        makeDependencies({
          createSession: (input) => {
            seen.push(input);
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
      const exitCode = await cli(
        [
          "session",
          "create",
          "--workspace",
          session.workspaceId,
          "--command-id",
          receipt.commandId,
          "--harness",
          kind,
          "--model",
          "vendor/model-1.5",
          "--effort",
          "xhigh",
          "--json",
        ],
        "0.0.0",
        capture.io,
      );
      return {
        executor: JSON.parse(capture.stdout.join("")).result.result.executor,
        exitCode,
        expected: executor,
        seen,
      };
    }),
  );
  created.forEach(({ executor, exitCode, expected, seen }) => {
    assert.equal(exitCode, 0);
    assert.deepEqual(seen, [
      {
        commandId: receipt.commandId,
        effort: "xhigh",
        executor: expected.kind,
        model: "vendor/model-1.5",
        workspaceId: session.workspaceId,
      },
    ]);
    assert.deepEqual(executor, expected);
  });
});

void test("refuses a --model with no executor, one for a kind that takes none, or of a bad shape, before transport", async () => {
  const refusals = [
    [["--model", "m"], /'--model' needs '--connection' or '--harness'/u],
    [
      ["--harness", "test-echo", "--model", "m"],
      /test-echo executor takes no model/u,
    ],
    [
      ["--harness", "codex-cli", "--model", "bad model"],
      /'--model' must be a model id/u,
    ],
  ] as const;
  const results = await Promise.all(
    refusals.map(async ([options]) => {
      const refused = createIo();
      const exitCode = await makeTestCli(makeDependencies())(
        ["session", "create", "--workspace", session.workspaceId, ...options],
        "0.0.0",
        refused.io,
      );
      return { exitCode, stderr: refused.stderr.join("") };
    }),
  );
  results.forEach((result, index) => {
    assert.equal(result.exitCode, 64);
    assert.match(result.stderr, refusals[index]?.[1] ?? /unreachable/u);
  });
});

void test("passes --agent, which fixes the harness, with --base to Session creation", async () => {
  const agentId = `agent_${"a".repeat(32)}`;
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        assert.deepEqual(input, {
          agentId,
          baseRef: "main",
          commandId: receipt.commandId,
          workspaceId: session.workspaceId,
        });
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
        "--agent",
        agentId,
        "--base",
        "main",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
});

void test("refuses --agent beside a selection the Agent definition already fixes", async () => {
  const agentId = `agent_${"a".repeat(32)}`;
  const withAgent = [
    ["--connection", "connection_codex_2"],
    ["--harness", "codex-cli"],
    ["--model", "gpt-5"],
    ["--effort", "high"],
    ["--agent-definition", definitionRef.key],
  ];
  const results = await Promise.all(
    withAgent.map(async (extra) => {
      const refused = createIo();
      const exitCode = await makeTestCli(makeDependencies())(
        [
          "session",
          "create",
          "--workspace",
          session.workspaceId,
          "--agent",
          agentId,
          ...extra,
        ],
        "0.0.0",
        refused.io,
      );
      return [exitCode, refused.stderr.join("").includes("'--agent'")];
    }),
  );
  assert.deepEqual(
    results,
    withAgent.map(() => [64, true]),
  );
});

void test("rejects partial, malformed, duplicate, and unknown selection flags before transport", async () => {
  const flags = [
    ["--agent-definition", definitionRef.key],
    ["--agent-definition-version", definitionRef.version],
    ["--agent-definition-digest", definitionRef.contentDigest],
  ];
  const partials = [1, 2, 3, 4, 5, 6].map((mask) =>
    flags.flatMap((flag, index) => ((mask & (1 << index)) === 0 ? [] : flag)),
  );
  const invalidValues = [
    ["--agent-definition", "../assistant"],
    ["--agent-definition-version", "1/2"],
    ["--agent-definition-digest", "latest"],
    ["--agent-definition-digest", `sha256:${"A".repeat(64)}`],
    ["--agent-definition-digest", "a".repeat(64)],
  ].map(([option, value]) =>
    flags.flatMap(
      ([name, original]) =>
        [name, name === option ? value : original] as string[],
    ),
  );
  await Effect.runPromise(
    Effect.forEach(
      [
        ...partials,
        ...invalidValues,
        [...flags.flat(), "--agent-definition", "other"],
        [...flags.flat(), "--agent-definition-unknown", "value"],
        ["--agent-definition"],
      ],
      (options) =>
        Effect.gen(function* () {
          const capture = createIo();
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
              capture.io,
            ),
          );
          assert.equal(exitCode, 64);
          assert.deepEqual(capture.stdout, []);
          assert.equal(
            JSON.parse(capture.stderr.join("")).error.code,
            "invalid_argument",
          );
        }),
    ),
  );
});
