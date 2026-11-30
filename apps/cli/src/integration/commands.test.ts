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
      applyMaiaAgentIntegration: record("agent.apply"),
      planClaudeCodeIntegration: record("claude.plan"),
      planCodexIntegration: record("plan"),
      planMaiaAgentIntegration: record("agent.plan"),
      removeClaudeCodeIntegration: record("claude.remove"),
      removeCodexIntegration: record("remove"),
      removeMaiaAgentIntegration: record("agent.remove"),
      statusClaudeCodeIntegration: record("claude.status"),
      statusCodexIntegration: record("status"),
      statusMaiaAgentIntegration: record("agent.status"),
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
      yield* output.run(["--json", "integration", "plan", "codex"]);
      yield* output.run(["--json", "integration", "status", "codex"]);
      yield* output.run([
        "--json",
        "integration",
        "apply",
        "codex",
        "--plan",
        "plan_codex_01",
        "--command-id",
        "command_apply",
      ]);
      yield* output.run([
        "--json",
        "integration",
        "remove",
        "codex",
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
      yield* output.run(["--json", "integration", "plan", "claude-code"]);
      yield* output.run(["--json", "integration", "status", "claude-code"]);
      yield* output.run([
        "--json",
        "integration",
        "apply",
        "claude-code",
        "--plan",
        "plan_claude_code_01",
        "--command-id",
        "command_apply",
      ]);
      yield* output.run([
        "--json",
        "integration",
        "remove",
        "claude-code",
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

void test("integration maia-agent commands map to their own four operations (D-447)", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture();
      yield* output.run(["--json", "integration", "plan", "maia-agent"]);
      yield* output.run(["--json", "integration", "status", "maia-agent"]);
      yield* output.run([
        "--json",
        "integration",
        "apply",
        "maia-agent",
        "--plan",
        "plan_maia_agent_01",
        "--command-id",
        "command_apply",
      ]);
      yield* output.run([
        "--json",
        "integration",
        "remove",
        "maia-agent",
        "--command-id",
        "command_remove",
      ]);
      assert.deepEqual(yield* Ref.get(output.calls), [
        { input: { integration: "maia-agent" }, name: "agent.plan" },
        { input: { integration: "maia-agent" }, name: "agent.status" },
        {
          input: { commandId: "command_apply", planId: "plan_maia_agent_01" },
          name: "agent.apply",
        },
        {
          input: { commandId: "command_remove", integration: "maia-agent" },
          name: "agent.remove",
        },
      ]);
    }),
  ));

const invalid = [
  ["integration"],
  ["integration", "pi-rpc", "plan"],
  ["integration", "codex"],
  ["integration", "apply", "codex"],
  ["integration", "plan", "codex", "extra"],
  ["integration", "grant", "codex"],
  ["integration", "claude", "plan"],
  ["integration", "apply", "claude-code"],
  ["integration", "apply", "maia-agent"],
  ["integration", "plan", "maia-agent", "extra"],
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
