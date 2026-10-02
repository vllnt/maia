import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Ref } from "effect";

import { type CliIo, makeCli } from "../index.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const fixture = () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<readonly unknown[]>([]);
    const stdout = yield* Ref.make<readonly string[]>([]);
    const record = (name: string) => (input: unknown) =>
      Ref.update(calls, (values) => [...values, { input, name }]).pipe(
        Effect.as({
          error: {
            code: "resource_not_found",
            message: "none",
            retryable: false,
          },
          ok: false as const,
        }),
      );
    const dependencies = scriptedDependencies(absentNodeConnector, {
      applyClaudeCodeIntegration: record("claude.apply"),
      applyCodexIntegration: record("apply"),
      planClaudeCodeIntegration: record("claude.plan"),
      planCodexIntegration: record("plan"),
      removeClaudeCodeIntegration: record("claude.remove"),
      removeCodexIntegration: record("remove"),
      statusClaudeCodeIntegration: record("claude.status"),
      statusCodexIntegration: record("status"),
    });
    const io: CliIo = {
      stderr: (text) => {
        Effect.runSync(Ref.update(stdout, (values) => [...values, text]));
      },
      stdout: (text) => {
        Effect.runSync(Ref.update(stdout, (values) => [...values, text]));
      },
    };
    const cli = makeCli(dependencies);
    return {
      calls,
      run: (argv: readonly string[]) => cli(argv, "0.0.0", io),
    };
  });

void test("integration codex commands map to the four authorization operations", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture();
      yield* output.run(["--json", "integration", "codex", "plan"]);
      yield* output.run(["--json", "integration", "codex", "status"]);
      yield* output.run([
        "--json",
        "integration",
        "codex",
        "apply",
        "plan_codex_01",
        "--command-id",
        "command_apply",
      ]);
      yield* output.run([
        "--json",
        "integration",
        "codex",
        "remove",
        "--command-id",
        "command_remove",
      ]);
      assert.deepEqual(yield* Ref.get(output.calls), [
        { input: { integration: "codex" }, name: "plan" },
        { input: { integration: "codex" }, name: "status" },
        {
          input: { commandId: "command_apply", planId: "plan_codex_01" },
          name: "apply",
        },
        {
          input: { commandId: "command_remove", integration: "codex" },
          name: "remove",
        },
      ]);
    }),
  ));

void test("integration claude-code commands map to their own four operations", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture();
      yield* output.run(["--json", "integration", "claude-code", "plan"]);
      yield* output.run(["--json", "integration", "claude-code", "status"]);
      yield* output.run([
        "--json",
        "integration",
        "claude-code",
        "apply",
        "plan_claude_code_01",
        "--command-id",
        "command_apply",
      ]);
      yield* output.run([
        "--json",
        "integration",
        "claude-code",
        "remove",
        "--command-id",
        "command_remove",
      ]);
      assert.deepEqual(yield* Ref.get(output.calls), [
        { input: { integration: "claude-code" }, name: "claude.plan" },
        { input: { integration: "claude-code" }, name: "claude.status" },
        {
          input: { commandId: "command_apply", planId: "plan_claude_code_01" },
          name: "claude.apply",
        },
        {
          input: { commandId: "command_remove", integration: "claude-code" },
          name: "claude.remove",
        },
      ]);
    }),
  ));

const invalid = [
  ["integration"],
  ["integration", "pi-rpc", "plan"],
  ["integration", "codex"],
  ["integration", "codex", "apply"],
  ["integration", "codex", "plan", "extra"],
  ["integration", "codex", "grant"],
  ["integration", "claude", "plan"],
  ["integration", "claude-code", "apply"],
] as const;
invalid.forEach((argv, index) => {
  void test(`integration rejects malformed input case ${String(index)} before any request`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture();
        assert.notEqual(yield* output.run(["--json", ...argv]), 0);
        assert.deepEqual(yield* Ref.get(output.calls), []);
      }),
    ));
});
