import { access, mkdir, rename, writeFile } from "node:fs/promises";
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
  parseBuiltSessionResult,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "./testing/built-session-node.js";
import { createBuiltIdleSession } from "./testing/session-fixture.js";

const RECOVERY_DRIVER_SOURCE = `
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
let buffer = "";
let initialized = false;
let suffix = "unknown";
const identityFor = (cwd) => {
  suffix = basename(cwd).endsWith("invalid") ? "invalid" : "recoverable";
  return {
    runtimeSessionId: "runtime_session_" + suffix,
    runtimeThreadId: "runtime_thread_" + suffix
  };
};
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
          runtimeSessionId: "runtime_session_" + (value.params?.threadId?.endsWith("invalid") ? "invalid" : "recoverable"),
          runtimeThreadId: value.params?.threadId
        };
    suffix = identity.runtimeThreadId.endsWith("invalid") ? "invalid" : "recoverable";
    if (value.method === "thread/resume") {
      writeFileSync(join(process.cwd(), "resume-" + identity.runtimeThreadId + ".barrier"), "resumed\\n", { flag: "wx", mode: 0o600 });
    }
    const result = {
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
    };
    process.stdout.write(JSON.stringify({ id: 2, result }) + "\\n");
  }
});
setInterval(() => undefined, 1000);
`;

const parseBuiltTurnContent = (stdout: string) => {
  const value = parseBuiltSessionResult(stdout);
  if (!Predicate.isObject(value) || value.contentIncluded !== true) {
    throw new TypeError("The built turn content result is invalid.");
  }
  return turnShowResultSchema.parse({ method: value.method, turn: value.turn });
};

describeTurnSourceCandidateBuiltSession(
  "built Codex session activation recovery",
  () => {
    it(
      "terminalizes pending work and continues other recovery when a repository was replaced",
      {
        timeout: builtSessionTestBudgetMs({
          barrierWaits: 7,
          cliCalls: 12,
          crashWaits: 1,
          idleSessions: 2,
          shutdowns: 1,
          startups: 2,
        }),
      },
      async () => {
        const root = await createOwnedBuiltSessionRoot();
        const driverPath = join(root, "codex-recovery-driver.mjs");
        await writeFile(driverPath, RECOVERY_DRIVER_SOURCE, {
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
        const invalid = await createBuiltIdleSession(
          node,
          "command_recovery_invalid",
          "repository-invalid",
        );
        const recoverable = await createBuiltIdleSession(
          node,
          "command_recovery_healthy",
          "repository-recoverable",
        );
        await Promise.all(
          (
            [
              [invalid.sessionId, "command_recovery_invalid_start"],
              [recoverable.sessionId, "command_recovery_healthy_start"],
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

        const runningCommandId = "command_recovery_running_turn";
        const runningOutput = await runBuiltSessionCli(
          node,
          [
            "turn",
            "send",
            invalid.sessionId,
            "--prompt-stdin",
            "--expected-revision",
            "3",
            "--command-id",
            runningCommandId,
            "--json",
          ],
          "Keep this turn running.",
        );
        expect(runningOutput.code, runningOutput.stderr).toBe(0);
        const runningResult = parseBuiltSessionResult(runningOutput.stdout);
        if (
          !Predicate.isObject(runningResult) ||
          typeof runningResult.turnId !== "string"
        ) {
          throw new TypeError("The running recovery turn result is invalid.");
        }
        await waitForSessionTurnRunningBarrier(node, runningResult.turnId);

        const queuedCommandId = "command_recovery_queued_turn";
        const queuedOutput = await runBuiltSessionCli(
          node,
          [
            "turn",
            "send",
            invalid.sessionId,
            "--prompt-stdin",
            "--expected-revision",
            "6",
            "--command-id",
            queuedCommandId,
            "--json",
          ],
          "This turn must remain queued.",
        );
        expect(queuedOutput.code, queuedOutput.stderr).toBe(0);
        const queuedResult = parseBuiltSessionResult(queuedOutput.stdout);
        if (
          !Predicate.isObject(queuedResult) ||
          typeof queuedResult.turnId !== "string"
        ) {
          throw new TypeError("The queued recovery turn result is invalid.");
        }

        expect(await crashBuiltSessionNode(node)).toBeNull();
        await rename(
          invalid.repositoryPath,
          `${invalid.repositoryPath}-original`,
        );
        await mkdir(invalid.repositoryPath, { mode: 0o700 });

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
        await waitForSessionActivationBarrier(restarted, invalid.sessionId);
        await waitForSessionActivationBarrier(restarted, recoverable.sessionId);
        await waitForSessionTestFile(
          restarted,
          "resume-runtime_thread_recoverable.barrier",
        );

        const failedSession = await runBuiltSessionCli(restarted, [
          "session",
          "show",
          invalid.sessionId,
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
          recoverable.sessionId,
          "--json",
        ]);
        expect(resumedSession.code, resumedSession.stderr).toBe(0);
        expect(
          sessionShowResultSchema.parse(
            parseBuiltSessionResult(resumedSession.stdout),
          ),
        ).toMatchObject({ session: { revision: "5", state: "running" } });

        const runningTurn = await runBuiltSessionCli(restarted, [
          "turn",
          "show",
          runningResult.turnId,
          "--include-content",
          "--json",
        ]);
        expect(runningTurn.code, runningTurn.stderr).toBe(0);
        expect(parseBuiltTurnContent(runningTurn.stdout)).toMatchObject({
          turn: {
            failureReason: "runtime_exited",
            state: "outcome-unknown",
          },
        });
        const queuedTurn = await runBuiltSessionCli(restarted, [
          "turn",
          "show",
          queuedResult.turnId,
          "--include-content",
          "--json",
        ]);
        expect(queuedTurn.code, queuedTurn.stderr).toBe(0);
        expect(parseBuiltTurnContent(queuedTurn.stdout)).toMatchObject({
          turn: {
            failureReason: "repository_changed",
            state: "failed",
          },
        });

        const receiptOutput = await runBuiltSessionCli(restarted, [
          "receipt",
          "show",
          queuedCommandId,
          "--json",
        ]);
        expect(receiptOutput.code, receiptOutput.stderr).toBe(0);
        const receipt = receiptGetResultSchema.parse(
          parseBuiltSessionResult(receiptOutput.stdout),
        );
        expect(receipt.receipt).toMatchObject({
          commandId: queuedCommandId,
          state: "succeeded",
          target: { id: queuedResult.turnId, type: "turn" },
        });
        expect(turnSchema.parse(receipt.result)).toMatchObject({
          id: queuedResult.turnId,
          state: "queued",
        });

        const eventsOutput = await runBuiltSessionCli(restarted, [
          "session",
          "events",
          invalid.sessionId,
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
              turnId: runningResult.turnId,
            },
          },
          {
            eventType: "session.runtime.recovery.requested",
            payload: { profile: "codex", runtime: "codex" },
          },
          {
            eventType: "turn.failed",
            payload: {
              profile: "codex",
              reason: "repository_changed",
              runtime: "codex",
              state: "failed",
              turnId: queuedResult.turnId,
            },
          },
          {
            eventType: "session.runtime.failed",
            payload: {
              profile: "codex",
              reason: "activation_failed",
              runtime: "codex",
            },
          },
        ]);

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
        await expect(
          access(
            join(
              restarted.runtimeDirectory,
              "resume-runtime_thread_invalid.barrier",
            ),
          ),
        ).rejects.toMatchObject({ code: "ENOENT" });
        expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
      },
    );
  },
);
