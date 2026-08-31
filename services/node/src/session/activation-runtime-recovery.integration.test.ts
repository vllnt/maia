import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  receiptGetResultSchema,
  sessionEventsListResultSchema,
  sessionShowResultSchema,
  turnSchema,
  turnShowResultSchema,
} from "@maiaos/protocol";
import * as Predicate from "effect/Predicate";
import { expect, it } from "vitest";

import {
  removeSessionActivationBarrier,
  waitForSessionActivationBarrier,
  waitForSessionTestFile,
  waitForSessionTurnRunningBarrier,
} from "./testing/activation-waiter.js";
import {
  builtSessionTestBudgetMs,
  crashBuiltSessionNode,
  createOwnedBuiltSessionRoot,
  describeBuiltSessionNode,
  describeTurnSourceCandidateBuiltSession,
  mapSequentially,
  parseBuiltSessionResult,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "./testing/built-session-node.js";
import { createBuiltIdleSession } from "./testing/session-fixture.js";

const RUNTIME_FAILURE_DRIVER_SOURCE = `
import { appendFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
let buffer = "";
let initialized = false;
let suffix = "unknown";
const identityFor = (cwd) => {
  suffix = basename(cwd).endsWith("runtime-failure") ? "failure" : "healthy";
  return {
    runtimeSessionId: "runtime_session_" + suffix,
    runtimeThreadId: "runtime_thread_" + suffix
  };
};
const validThreadResult = (cwd, identity) => ({
  approvalPolicy: "never",
  approvalsReviewer: "user",
  cwd,
  model: "gpt-5.6",
  modelProvider: "openai",
  sandbox: { type: "readOnly" },
  thread: {
    cliVersion: "0.147.0",
    createdAt: 1,
    cwd,
    ephemeral: false,
    id: identity.runtimeThreadId,
    modelProvider: "openai",
    preview: "",
    sessionId: identity.runtimeSessionId,
    source: "appServer",
    status: { type: "idle" },
    turns: [],
    updatedAt: 1
  }
});
process.stdin.setEncoding("utf8");
process.stdin.on("end", () => process.exit(0));
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const value = JSON.parse(line);
    if (value.method === "initialize") {
      process.stdout.write(JSON.stringify({ id: 0, result: { codexHome: "/private/codex", platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/0.147.0 (test)" } }) + "\\n");
      continue;
    }
    if (value.method === "initialized") {
      initialized = true;
      continue;
    }
    if (value.method === "account/read") {
      if (!initialized) process.exit(5);
      process.stdout.write(JSON.stringify({ id: 1, result: { account: null, requiresOpenaiAuth: true } }) + "\\n");
      continue;
    }
    if (value.method === "thread/name/set") {
      process.stdout.write(JSON.stringify({ id: 3, result: {} }) + "\\n");
      continue;
    }
    if (value.method === "turn/start") {
      const runtimeTurnId = "runtime_turn_" + suffix;
      const running = { id: runtimeTurnId, items: [], itemsView: "full", status: "inProgress", error: null, startedAt: 1, completedAt: null, durationMs: null };
      writeFileSync(join(process.cwd(), "turn-started-" + runtimeTurnId + ".barrier"), "started\\n", { flag: "wx", mode: 0o600 });
      process.stdout.write(JSON.stringify({ method: "turn/started", params: { threadId: "runtime_thread_" + suffix, turn: running } }) + "\\n");
      process.stdout.write(JSON.stringify({ id: 4, result: { turn: running } }) + "\\n");
      continue;
    }
    if (value.method !== "thread/start" && value.method !== "thread/resume") continue;
    const cwd = value.params?.cwd ?? process.cwd();
    const identity = value.method === "thread/start"
      ? identityFor(cwd)
      : {
          runtimeSessionId: "runtime_session_" + (value.params?.threadId?.endsWith("failure") ? "failure" : "healthy"),
          runtimeThreadId: value.params?.threadId
        };
    suffix = identity.runtimeThreadId.endsWith("failure") ? "failure" : "healthy";
    const operation = value.method === "thread/start" ? "start" : "resume";
    const pastTenseOperation = operation === "start" ? "started" : "resumed";
    appendFileSync(join(process.cwd(), "thread-" + operation + "-" + suffix + ".attempts"), pastTenseOperation + "\\n", { mode: 0o600 });
    if (value.method === "thread/resume") {
      writeFileSync(join(process.cwd(), "resume-" + identity.runtimeThreadId + ".barrier"), "resumed\\n", { flag: "wx", mode: 0o600 });
      if (suffix === "failure") {
        process.stdout.write(JSON.stringify({ id: 2, result: {} }) + "\\n");
        continue;
      }
    }
    process.stdout.write(JSON.stringify({ id: 2, result: validThreadResult(cwd, identity) }) + "\\n");
  }
});
setInterval(() => undefined, 1000);
`;

const parseTurn = (stdout: string) => {
  const value = parseBuiltSessionResult(stdout);
  if (!Predicate.isObject(value) || value.contentIncluded !== true) {
    throw new TypeError("The built turn content result is invalid.");
  }
  return turnShowResultSchema.parse({ method: value.method, turn: value.turn });
};

const requireTurnId = (stdout: string): string => {
  const value = parseBuiltSessionResult(stdout);
  if (!Predicate.isObject(value) || typeof value.turnId !== "string") {
    throw new TypeError("The built recovery turn result is invalid.");
  }
  return value.turnId;
};

const showReceipt = async (
  node: Parameters<typeof runBuiltSessionCli>[0],
  commandId: string,
) => {
  const output = await runBuiltSessionCli(node, [
    "receipt",
    "show",
    commandId,
    "--json",
  ]);
  expect(output.code, output.stderr).toBe(0);
  return receiptGetResultSchema.parse(parseBuiltSessionResult(output.stdout));
};

describeTurnSourceCandidateBuiltSession(
  "built Codex runtime activation recovery",
  () => {
    it(
      "terminalizes a failed resume and continues with the next independent session",
      {
        timeout: builtSessionTestBudgetMs({
          barrierWaits: 8,
          cliCalls: 12,
          crashWaits: 1,
          idleSessions: 2,
          shutdowns: 1,
          startups: 2,
        }),
      },
      async () => {
        const root = await createOwnedBuiltSessionRoot();
        const driverPath = join(root, "codex-runtime-failure-driver.mjs");
        await writeFile(driverPath, RUNTIME_FAILURE_DRIVER_SOURCE, {
          encoding: "utf8",
          mode: 0o600,
        });
        const node = await startBuiltSessionNode({
          activationBarrier: true,
          codexDriver: driverPath,
          root,
          turnBarrier: true,
          turnSourceCandidateTestEntries: true,
        });
        const failing = await createBuiltIdleSession(
          node,
          "command_runtime_failure",
          "repository-runtime-failure",
        );
        const healthy = await createBuiltIdleSession(
          node,
          "command_runtime_healthy",
          "repository-runtime-healthy",
        );
        await Promise.all(
          (
            [
              [failing.sessionId, "command_runtime_failure_start"],
              [healthy.sessionId, "command_runtime_healthy_start"],
            ] as const
          ).map(async ([sessionId, commandId]) => {
            const started = await runBuiltSessionCli(node, [
              "session",
              "start",
              sessionId,
              "--expected-revision",
              "1",
              "--command-id",
              commandId,
              "--json",
            ]);
            expect(
              started.code,
              `${started.stderr}\n${describeBuiltSessionNode(node)}`,
            ).toBe(0);
            await waitForSessionActivationBarrier(node, sessionId);
            await removeSessionActivationBarrier(node, sessionId);
          }),
        );

        const runningCommandId = "command_runtime_failure_running";
        const runningOutput = await runBuiltSessionCli(
          node,
          [
            "turn",
            "send",
            failing.sessionId,
            "--prompt-stdin",
            "--expected-revision",
            "3",
            "--command-id",
            runningCommandId,
            "--json",
          ],
          "Keep this turn in flight.",
        );
        expect(
          runningOutput.code,
          `${runningOutput.stderr}\n${describeBuiltSessionNode(node)}`,
        ).toBe(0);
        const runningTurnId = requireTurnId(runningOutput.stdout);
        await waitForSessionTurnRunningBarrier(node, runningTurnId);

        const queuedCommandId = "command_runtime_failure_queued";
        const queuedOutput = await runBuiltSessionCli(
          node,
          [
            "turn",
            "send",
            failing.sessionId,
            "--prompt-stdin",
            "--expected-revision",
            "6",
            "--command-id",
            queuedCommandId,
            "--json",
          ],
          "Keep this turn queued.",
        );
        expect(queuedOutput.code, queuedOutput.stderr).toBe(0);
        const queuedTurnId = requireTurnId(queuedOutput.stdout);

        expect(await crashBuiltSessionNode(node)).toBeNull();
        const restarted = await startBuiltSessionNode({
          activationBarrier: true,
          codexDriver: driverPath,
          reconciliationBarrier: true,
          root,
          turnSourceCandidateTestEntries: true,
        });
        await waitForSessionTestFile(
          restarted,
          "session-reconciliation.barrier",
        );
        await waitForSessionActivationBarrier(restarted, failing.sessionId);
        await waitForSessionActivationBarrier(restarted, healthy.sessionId);
        await waitForSessionTestFile(
          restarted,
          "resume-runtime_thread_failure.barrier",
        );
        await waitForSessionTestFile(
          restarted,
          "resume-runtime_thread_healthy.barrier",
        );

        const failedSession = await runBuiltSessionCli(restarted, [
          "session",
          "show",
          failing.sessionId,
          "--json",
        ]);
        expect(failedSession.code, failedSession.stderr).toBe(0);
        expect(
          sessionShowResultSchema.parse(
            parseBuiltSessionResult(failedSession.stdout),
          ),
        ).toMatchObject({ session: { revision: "11", state: "failed" } });
        const resumedSession = await runBuiltSessionCli(restarted, [
          "session",
          "show",
          healthy.sessionId,
          "--json",
        ]);
        expect(resumedSession.code, resumedSession.stderr).toBe(0);
        expect(
          sessionShowResultSchema.parse(
            parseBuiltSessionResult(resumedSession.stdout),
          ),
        ).toMatchObject({ session: { revision: "5", state: "running" } });

        await mapSequentially(
          [
            [
              runningTurnId,
              { failureReason: "runtime_exited", state: "outcome-unknown" },
            ],
            [
              queuedTurnId,
              { failureReason: "runtime_failed", state: "failed" },
            ],
          ] as const,
          async ([turnId, expected]) => {
            const output = await runBuiltSessionCli(restarted, [
              "turn",
              "show",
              turnId,
              "--include-content",
              "--json",
            ]);
            expect(output.code, output.stderr).toBe(0);
            expect(parseTurn(output.stdout)).toMatchObject({ turn: expected });
          },
        );

        await mapSequentially(
          [
            [runningCommandId, runningTurnId],
            [queuedCommandId, queuedTurnId],
          ] as const,
          async ([commandId, turnId]) => {
            const receipt = await showReceipt(restarted, commandId);
            expect(receipt.receipt).toMatchObject({
              commandId,
              state: "succeeded",
              target: { id: turnId, type: "turn" },
            });
            expect(turnSchema.parse(receipt.result)).toMatchObject({
              id: turnId,
              state: "queued",
            });
          },
        );

        const eventsOutput = await runBuiltSessionCli(restarted, [
          "session",
          "events",
          failing.sessionId,
          "--limit",
          "16",
          "--json",
        ]);
        expect(eventsOutput.code, eventsOutput.stderr).toBe(0);
        const events = sessionEventsListResultSchema.parse(
          parseBuiltSessionResult(eventsOutput.stdout),
        );
        expect(
          events.items.slice(-4).map(({ eventType, payload }) => ({
            eventType,
            payload,
          })),
        ).toEqual([
          {
            eventType: "turn.failed",
            payload: {
              profile: "codex",
              reason: "runtime_exited",
              runtime: "codex",
              state: "outcome-unknown",
              turnId: runningTurnId,
            },
          },
          {
            eventType: "session.runtime.recovery.requested",
            payload: { profile: "codex", runtime: "codex" },
          },
          {
            eventType: "session.runtime.failed",
            payload: {
              profile: "codex",
              reason: "activation_failed",
              runtime: "codex",
            },
          },
          {
            eventType: "turn.failed",
            payload: {
              profile: "codex",
              reason: "runtime_failed",
              runtime: "codex",
              state: "failed",
              turnId: queuedTurnId,
            },
          },
        ]);

        expect(
          await readFile(
            join(restarted.runtimeDirectory, "thread-start-failure.attempts"),
            "utf8",
          ),
        ).toBe("started\n");
        expect(
          await readFile(
            join(restarted.runtimeDirectory, "thread-resume-failure.attempts"),
            "utf8",
          ),
        ).toBe("resumed\n");
        expect(
          await readFile(
            join(restarted.runtimeDirectory, "thread-start-healthy.attempts"),
            "utf8",
          ),
        ).toBe("started\n");
        expect(
          await readFile(
            join(restarted.runtimeDirectory, "thread-resume-healthy.attempts"),
            "utf8",
          ),
        ).toBe("resumed\n");

        const status = await runBuiltSessionCli(restarted, [
          "status",
          "--json",
        ]);
        expect(status.code, status.stderr).toBe(0);
        const statusJson = JSON.parse(status.stdout) as {
          readonly result?: { readonly node?: unknown };
        };
        expect(statusJson).toMatchObject({
          ok: true,
          result: { command: "status", lifecycle: "ready" },
        });
        expect(statusJson.result?.node).toBeUndefined();
        expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
      },
    );
  },
);
