import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import type { CliDependencies, CliDependencyResolver } from "../../../index.js";
import { makeTestCli } from "../../../testing/cli.js";
import { createIo, makeDependencies } from "../testing/dependencies.js";
import { receipt, session } from "../testing/sessions.js";

const run = async (
  dependencies: CliDependencies | CliDependencyResolver,
  argv: readonly string[],
) => {
  const capture = createIo();
  const code = await makeTestCli(dependencies)(argv, "0.0.0", capture.io);
  return {
    code,
    stderr: capture.stderr.join(""),
    stdout: capture.stdout.join(""),
  };
};

/** The Node's answer to a stop: the Session at its next revision, stopped. */
const stopAnswer = (sessionId: string) => ({
  delivery: "new" as const,
  method: "session.stop" as const,
  receipt: {
    ...receipt,
    aggregateRevision: "2",
    method: "session.stop",
    target: { id: sessionId, type: "session" as const },
  },
  session: {
    ...session,
    id: sessionId,
    revision: "2",
    state: "stopped" as const,
  },
});

const child = {
  ...session,
  id: "session_02",
  parentSessionId: session.id,
  revision: "4",
  state: "running",
} as const;

/** The registry answer that makes these walks print one error line before the Sessions they stop. */
const registryDown = {
  error: {
    code: "storage_unavailable",
    message: "The Node registry cannot be read.",
    retryable: true,
  },
  ok: false,
} as const;

/**
 * A Node that holds the parent as stopped and one running child; `calls`
 * collects every call it takes. A resolver binds it, as the real CLI binds
 * each Node, and that makes the walk read the registry.
 */
const nodeWithOneChild =
  (calls: unknown[]): CliDependencyResolver =>
  () =>
    makeDependencies({
      listRemoteNodes: () => Effect.succeed(registryDown),
      listSessions: (input) => {
        calls.push(["list", input.parentSessionId]);
        return Effect.succeed({
          ok: true,
          value: {
            items: input.parentSessionId === session.id ? [child] : [],
            method: "session.list",
          },
        });
      },
      showSession: (sessionId) =>
        Effect.succeed({
          ok: true,
          value: {
            method: "session.show",
            session: { ...session, id: sessionId, state: "stopped" },
          },
        }),
      stopSession: (input) => {
        calls.push(["stop", input]);
        return Effect.succeed({
          ok: true,
          value: stopAnswer(input.sessionId),
        });
      },
    });

void test("session stop and session resume are refused before any request when the Node offers neither", async () => {
  const stop = await run(makeDependencies(), [
    "session",
    "stop",
    session.id,
    "--expected-revision",
    "1",
  ]);
  const resume = await run(makeDependencies(), [
    "session",
    "resume",
    session.id,
    "--expected-revision",
    "1",
  ]);
  assert.deepEqual([stop.code, resume.code], [64, 64]);
  assert.match(stop.stderr, /Session stop is unavailable\./u);
  assert.match(resume.stderr, /Session resume is unavailable\./u);
  assert.deepEqual([stop.stdout, resume.stdout], ["", ""]);
});

void test("a stop --children its Node refuses with a conflict names the command that stops what runs below", async () => {
  const calls: unknown[] = [];
  const dependencies = makeDependencies({
    stopSession: (input) => {
      calls.push(["stop", input]);
      return Effect.succeed({
        error: {
          code: "storage_conflict",
          message: "The session revision changed before the stop.",
          retryable: true,
        },
        ok: false,
      });
    },
  });
  const stop = ["session", "stop", session.id, "--expected-revision", "1"];
  const withChildren = await run(dependencies, [...stop, "--children"]);
  const alone = await run(dependencies, stop);
  assert.notEqual(withChildren.code, 0);
  assert.equal(
    withChildren.stderr.trim(),
    `maia: The session revision changed before the stop. Nothing below it was asked. If it has stopped, run 'maia session reconcile ${session.id}' to stop what runs below it.`,
  );
  assert.notEqual(alone.code, 0);
  assert.equal(
    alone.stderr.trim(),
    "maia: The session revision changed before the stop.",
  );
  assert.equal(calls.length, 2);
});

void test("session stop --children stops the Session, then each child at its listed revision, and prints the registry's error first", async () => {
  const calls: unknown[] = [];
  const stopped = await run(nodeWithOneChild(calls), [
    "--json",
    "session",
    "stop",
    session.id,
    "--expected-revision",
    "1",
    "--children",
  ]);
  assert.deepEqual(calls, [
    ["stop", { expectedRevision: "1", sessionId: session.id }],
    ["list", session.id],
    ["stop", { expectedRevision: "4", sessionId: child.id }],
    ["list", child.id],
  ]);
  const output = JSON.parse(stopped.stdout) as {
    result: { result: { children: unknown[] } };
  };
  assert.deepEqual(output.result.result.children, [
    { error: registryDown.error, node: "local" },
    {
      node: "local",
      parentSessionId: session.id,
      sessionId: child.id,
      state: "stopped",
    },
  ]);
  assert.equal(stopped.code, 75);
});

void test("session reconcile stops what still runs below a stopped Session and prints the registry's error before it", async () => {
  const calls: unknown[] = [];
  const reconciled = await run(nodeWithOneChild(calls), [
    "--json",
    "session",
    "reconcile",
    session.id,
  ]);
  assert.deepEqual(calls, [
    ["list", session.id],
    ["stop", { expectedRevision: "4", sessionId: child.id }],
    ["list", child.id],
  ]);
  const output = JSON.parse(reconciled.stdout) as {
    result: { result: { children: unknown[]; sessionId: string } };
  };
  assert.equal(output.result.result.sessionId, session.id);
  assert.deepEqual(output.result.result.children, [
    { error: registryDown.error, node: "local" },
    {
      node: "local",
      parentSessionId: session.id,
      sessionId: child.id,
      state: "stopped",
    },
  ]);
  assert.equal(reconciled.code, 75);
});
