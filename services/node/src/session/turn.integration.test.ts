import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  sessionEventsListResultSchema,
  sessionShowResultSchema,
  turnShowResultSchema,
} from "@maiaos/protocol";
import * as Predicate from "effect/Predicate";
import { afterAll, expect, it } from "vitest";

import {
  removeSessionActivationBarrier,
  waitForSessionActivationBarrier,
  waitForSessionTurnBarrier,
} from "./testing/activation-waiter.js";
import {
  builtSessionTestBudgetMs,
  createOwnedBuiltSessionRoot,
  describeBuiltSessionNode,
  describeTurnSourceCandidateBuiltSession,
  disposeTurnSourceCandidateTestExecutables,
  inspectOwnedBuiltSessionTemporary,
  listOwnedBuiltSessionTemporaries,
  parseBuiltSessionResult,
  reapOwnedBuiltSessionRoot,
  removeOwnedBuiltSessionTemporary,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "./testing/built-session-node.js";
import { createBuiltIdleSession } from "./testing/session-fixture.js";

const DRIVER_SOURCE = `
let buffer = "";
let initialized = false;
process.stdin.setEncoding("utf8");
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
      if (value.id !== 3 || !value.params?.name?.startsWith("Maia session session_") || value.params?.threadId !== "runtime_thread_01") process.exit(6);
      process.stdout.write(JSON.stringify({ id: 3, result: {} }) + "\\n");
      continue;
    }
    if (value.method === "turn/start") {
      if (value.id !== 4 || value.params?.threadId !== "runtime_thread_01" || value.params?.input?.[0]?.type !== "text") process.exit(8);
      const running = { id: "runtime_turn_01", items: [], itemsView: "full", status: "inProgress", error: null, startedAt: 1, completedAt: null, durationMs: null };
      const message = { type: "agentMessage", id: "item_01", text: "Repository inspected.", phase: "final_answer", memoryCitation: null };
      const completed = { ...running, items: [message], status: "completed", completedAt: 2, durationMs: 1000 };
      const usage = { totalTokens: 12, inputTokens: 8, cachedInputTokens: 2, cacheWriteInputTokens: 0, outputTokens: 4, reasoningOutputTokens: 1 };
      process.stdout.write(JSON.stringify({ method: "turn/started", params: { threadId: "runtime_thread_01", turn: running } }) + "\\n");
      process.stdout.write(JSON.stringify({ id: 4, result: { turn: running } }) + "\\n");
      process.stdout.write(JSON.stringify({ method: "thread/tokenUsage/updated", params: { threadId: "runtime_thread_01", turnId: "runtime_turn_01", tokenUsage: { last: usage, total: usage, modelContextWindow: 128000 } } }) + "\\n");
      process.stdout.write(JSON.stringify({ method: "turn/completed", params: { threadId: "runtime_thread_01", turn: completed } }) + "\\n");
      continue;
    }
    if (value.method !== "thread/start" && value.method !== "thread/resume") continue;
    if (value.method === "thread/start" && (value.params?.approvalPolicy !== "never" || value.params?.sandbox !== "read-only")) process.exit(7);
    const threadId = value.method === "thread/resume" ? value.params?.threadId : "runtime_thread_01";
    const result = {
      approvalPolicy: "never",
      approvalsReviewer: "user",
      cwd: value.params?.cwd ?? process.cwd(),
      model: "gpt-5.6",
      modelProvider: "openai",
      sandbox: { type: "readOnly" },
      thread: {
        cliVersion: "0.147.0",
        createdAt: 1,
        cwd: value.params?.cwd ?? process.cwd(),
        ephemeral: false,
        id: threadId,
        modelProvider: "openai",
        preview: "",
        sessionId: "runtime_session_01",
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

afterAll(async () => {
  const owned = listOwnedBuiltSessionTemporaries();
  await disposeTurnSourceCandidateTestExecutables();
  expect(
    listOwnedBuiltSessionTemporaries().filter((record) => !record.removed),
  ).toEqual([]);
  await Promise.all(
    owned.map(async (record) => {
      expect(inspectOwnedBuiltSessionTemporary(record.path)?.removed).toBe(
        true,
      );
      await expect(access(record.path)).rejects.toMatchObject({
        code: "ENOENT",
      });
    }),
  );
});

describeTurnSourceCandidateBuiltSession("built Codex session turns", () => {
  it(
    "executes and preserves a durable turn across node restart",
    {
      timeout: builtSessionTestBudgetMs({
        barrierWaits: 3,
        cliCalls: 7,
        idleSessions: 1,
        shutdowns: 2,
        startups: 2,
      }),
    },
    async () => {
      const root = await createOwnedBuiltSessionRoot();
      try {
        const driverPath = join(root, "codex-driver.mjs");
        await writeFile(driverPath, DRIVER_SOURCE, {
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
        const { sessionId } = await createBuiltIdleSession(
          node,
          "command_activation",
        );

        const started = await runBuiltSessionCli(node, [
          "session",
          "start",
          sessionId,
          "--expected-revision",
          "1",
          "--command-id",
          "command_activation_start",
          "--json",
        ]);
        expect(started.code, started.stderr).toBe(0);
        await waitForSessionActivationBarrier(node, sessionId);
        await removeSessionActivationBarrier(node, sessionId);
        const sent = await runBuiltSessionCli(
          node,
          [
            "turn",
            "send",
            sessionId,
            "--prompt-stdin",
            "--expected-revision",
            "3",
            "--command-id",
            "command_turn_built",
            "--json",
          ],
          "Inspect the repository.",
        );
        expect(
          sent.code,
          `${sent.stderr}\n${describeBuiltSessionNode(node)}`,
        ).toBe(0);
        const sentResult = parseBuiltSessionResult(sent.stdout);
        if (
          !Predicate.isObject(sentResult) ||
          typeof sentResult.turnId !== "string"
        ) {
          throw new TypeError("The built turn result is invalid.");
        }
        const turnId = sentResult.turnId;
        await waitForSessionTurnBarrier(node, turnId);
        const completed = await runBuiltSessionCli(node, [
          "turn",
          "show",
          turnId,
          "--include-content",
          "--json",
        ]);
        expect(completed.code, completed.stderr).toBe(0);
        expect(parseBuiltTurnContent(completed.stdout)).toMatchObject({
          turn: {
            responseText: "Repository inspected.",
            state: "completed",
            tokenUsage: { totalTokens: 12 },
          },
        });
        expect(await shutdownBuiltSessionNode(node)).toBe(0);

        const restarted = await startBuiltSessionNode({
          activationBarrier: true,
          codexDriver: driverPath,
          root,
          turnSourceCandidateTestEntries: true,
        });
        await waitForSessionActivationBarrier(restarted, sessionId);
        const resumed = await runBuiltSessionCli(restarted, [
          "session",
          "show",
          sessionId,
          "--json",
        ]);
        expect(resumed.code, resumed.stderr).toBe(0);
        expect(
          sessionShowResultSchema.parse(
            parseBuiltSessionResult(resumed.stdout),
          ),
        ).toMatchObject({ session: { revision: "9", state: "running" } });
        const completedAfterRestart = await runBuiltSessionCli(restarted, [
          "turn",
          "show",
          turnId,
          "--include-content",
          "--json",
        ]);
        expect(completedAfterRestart.code, completedAfterRestart.stderr).toBe(
          0,
        );
        expect(
          parseBuiltTurnContent(completedAfterRestart.stdout),
        ).toMatchObject({
          turn: { responseText: "Repository inspected.", state: "completed" },
        });
        const events = await runBuiltSessionCli(restarted, [
          "session",
          "events",
          sessionId,
          "--limit",
          "16",
          "--json",
        ]);
        expect(events.code, events.stderr).toBe(0);
        expect(
          sessionEventsListResultSchema
            .parse(parseBuiltSessionResult(events.stdout))
            .items.map(({ eventType }) => eventType),
        ).toEqual([
          "session.created",
          "session.start.requested",
          "session.runtime.started",
          "turn.queued",
          "turn.dispatching",
          "turn.started",
          "turn.completed",
          "session.runtime.recovery.requested",
          "session.runtime.resumed",
        ]);
        expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
        const telemetry = await readFile(
          join(restarted.runtimeDirectory, "events.ndjson"),
          "utf8",
        );
        const records = telemetry
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(records).toContainEqual(
          expect.objectContaining({
            attributes: expect.objectContaining({ turnOutcome: "completed" }),
            name: "maia.node.runtime.codex.turn",
            recordType: "trace",
          }),
        );
        const metrics = records.flatMap((record): readonly unknown[] => {
          const values: unknown = record.metrics;
          return Array.isArray(values) ? (values as unknown[]) : [];
        });
        expect(metrics).toContainEqual(
          expect.objectContaining({
            id: "maia_node_codex_turn_outcomes_total",
            state: expect.objectContaining({
              occurrences: expect.objectContaining({ completed: 1 }),
            }),
            type: "Frequency",
          }),
        );
      } finally {
        await reapOwnedBuiltSessionRoot(root);
        await removeOwnedBuiltSessionTemporary(root);
      }
    },
  );
});
