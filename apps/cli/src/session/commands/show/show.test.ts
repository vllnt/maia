import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import type { CliIo } from "../../../index.js";
import { makeTestCli, runWithCliServices } from "../../../testing/cli.js";
import {
  absentNodeConnector,
  NO_REMOTE_NODES,
  scriptedCall,
  scriptedDependencies,
} from "../../../testing/scripted-node.js";
import { observed } from "../../testing/observation.js";
import { createIo, makeDependencies } from "../testing/dependencies.js";
import { session } from "../testing/sessions.js";

import { runSessionOpen } from "./show.js";

const runObserve = async (argv: readonly string[]) => {
  const calls: unknown[] = [];
  const stdout: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    observeSessions: (input) =>
      Effect.sync(() => {
        calls.push(input);
        return { ok: true as const, value: observed };
      }),
  });
  const io: CliIo = {
    stderr: (text) => stdout.push(text),
    stdout: (text) => stdout.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: stdout.join("") };
};

void test("session observe sends every live Session or the named ids", async () => {
  const all = await runObserve(["session", "observe"]);
  const named = await runObserve([
    "--json",
    "session",
    "observe",
    "session_live",
    "session_parked",
    "--stall-after",
    "60s",
  ]);
  assert.equal(all.code, 0);
  assert.deepEqual(all.calls, [{}]);
  assert.deepEqual(named.calls, [
    { sessionIds: ["session_live", "session_parked"], stallAfterSeconds: 60 },
  ]);
  assert.deepEqual(JSON.parse(named.output), {
    ok: true,
    result: { command: "session.observe", result: observed },
  });
});

void test("session observe rejects a stall window outside its bounds before any request", async () => {
  const invalid = ["9", "86401", "1.5", "abc", "0"];
  const results = await Promise.all(
    invalid.map((value) =>
      runObserve(["session", "observe", "--stall-after", value]),
    ),
  );
  assert.deepEqual(
    results.map((result) => [result.code === 0, result.calls.length]),
    invalid.map(() => [false, 0]),
  );
});

void test("session open reads the remote worktree path without launching a local editor", async () => {
  const { io, stdout } = createIo();
  const path = "/checkout/remote project";
  const dependencies = makeDependencies({
    showSession: (sessionId, includeWorktreePath) => {
      assert.equal(sessionId, session.id);
      assert.equal(includeWorktreePath, true);
      return Effect.succeed({
        ok: true,
        value: {
          method: "session.show",
          session: {
            ...session,
            worktree: {
              baseRef: "main",
              baseRevision: "a".repeat(40),
              branch: "maia/workspace_01",
              path,
              setup: "none",
              state: "active",
            },
          },
        },
      });
    },
  });
  const code = await runWithCliServices(
    runSessionOpen([session.id], {
      dependencies,
      io,
      json: false,
      node: "example-node",
      version: "0.0.0",
    }),
  );
  assert.equal(code, 0);
  assert.deepEqual(stdout, [path]);
});

void test("session open sends only the resolved local Session to the Node editor", async () => {
  const { io, stderr } = createIo();
  const observed: unknown[] = [];
  const dependencies = makeDependencies({
    call: scriptedCall((payload) => {
      observed.push(payload);
      return {
        error: {
          code: "configuration_invalid",
          message: "The configured editor is unavailable.",
          retryable: false,
        },
        ok: false,
      };
    }),
    showSession: (_sessionId, includeWorktreePath) => {
      assert.equal(includeWorktreePath, true);
      return Effect.succeed({
        ok: true,
        value: {
          method: "session.show",
          session: {
            ...session,
            worktree: {
              baseRef: "main",
              baseRevision: "a".repeat(40),
              branch: "maia/workspace_01",
              path: "/checkout/local project",
              setup: "none",
              state: "active",
            },
          },
        },
      });
    },
  });
  const code = await runWithCliServices(
    runSessionOpen(["session_prefix"], {
      dependencies,
      io,
      json: false,
      node: "local",
      version: "0.0.0",
    }),
  );
  assert.notEqual(code, 0);
  assert.match(stderr.join(""), /The configured editor is unavailable/u);
  assert.equal(observed.length, 1);
  const [request] = observed;
  assert.ok(
    request !== undefined && typeof request === "object" && request !== null,
  );
  assert.equal(Reflect.get(request, "method"), "editor.open");
  const parameters: unknown = Reflect.get(request, "parameters");
  assert.ok(parameters !== null && typeof parameters === "object");
  assert.equal(Reflect.get(parameters, "sessionId"), session.id);
  assert.equal(typeof Reflect.get(parameters, "commandId"), "string");
  assert.deepEqual(Object.keys(parameters).sort(), ["commandId", "sessionId"]);
});
