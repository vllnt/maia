import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  sessionEventsListResultSchema,
  sessionShowResultSchema,
} from "@maiaos/protocol";
import { expect, it } from "vitest";

import {
  removeSessionActivationBarrier,
  waitForSessionActivationBarrier,
} from "./testing/activation-waiter.js";
import {
  builtSessionTestBudgetMs,
  describeBuiltSessionNode,
  describeStrongBuiltSession,
  parseBuiltSessionResult,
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

const SPAWN_MARKER = "codex-session-spawned.barrier";
const MARKING_DRIVER_SOURCE = `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
writeFileSync(join(process.cwd(), "${SPAWN_MARKER}"), "spawned\\n", { flag: "wx", mode: 0o600 });
setInterval(() => undefined, 1000);
`;

describeStrongBuiltSession("built Codex session activation", () => {
  it(
    "starts and resumes the exact durable native thread across node restart",
    {
      timeout: builtSessionTestBudgetMs({
        barrierWaits: 2,
        cliCalls: 4,
        idleSessions: 1,
        shutdowns: 2,
        startups: 2,
      }),
    },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-s-"));
      const driverPath = join(root, "codex-driver.mjs");
      await writeFile(driverPath, DRIVER_SOURCE, {
        encoding: "utf8",
        mode: 0o600,
      });
      const node = await startBuiltSessionNode({
        activationBarrier: true,
        codexDriver: driverPath,
        root,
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
      expect(parseBuiltSessionResult(started.stdout)).toMatchObject({
        revision: "2",
        sessionId,
        state: "starting",
      });
      await waitForSessionActivationBarrier(node, sessionId);
      const running = await runBuiltSessionCli(node, [
        "session",
        "show",
        sessionId,
        "--json",
      ]);
      expect(
        running.code,
        `${running.stderr}\n${describeBuiltSessionNode(node)}`,
      ).toBe(0);
      expect(
        sessionShowResultSchema.parse(parseBuiltSessionResult(running.stdout)),
      ).toMatchObject({ session: { revision: "3", state: "running" } });
      await removeSessionActivationBarrier(node, sessionId);
      expect(await shutdownBuiltSessionNode(node)).toBe(0);

      const restarted = await startBuiltSessionNode({
        activationBarrier: true,
        codexDriver: driverPath,
        root,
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
        sessionShowResultSchema.parse(parseBuiltSessionResult(resumed.stdout)),
      ).toMatchObject({ session: { revision: "5", state: "running" } });
      const events = await runBuiltSessionCli(restarted, [
        "session",
        "events",
        sessionId,
        "--limit",
        "8",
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
          attributes: expect.objectContaining({
            sessionOperation: "resume",
            sessionOutcome: "ready",
          }),
          name: "maia.node.runtime.codex.session.activation",
          recordType: "trace",
        }),
      );
      const sessionMetrics = records.flatMap((record): readonly unknown[] => {
        const metrics: unknown = record.metrics;
        return Array.isArray(metrics) ? (metrics as unknown[]) : [];
      });
      expect(sessionMetrics).toContainEqual(
        expect.objectContaining({
          id: "maia_node_codex_session_outcomes_total",
          state: expect.objectContaining({
            occurrences: expect.objectContaining({ ["resume:ready"]: 1 }),
          }),
          type: "Frequency",
        }),
      );
      expect(sessionMetrics).toContainEqual(
        expect.objectContaining({
          attributes: { operation: "resume", outcome: "ready" },
          id: "maia_node_codex_session_activation_duration_ms",
          state: expect.objectContaining({ count: 1 }),
          type: "Histogram",
        }),
      );
    },
  );

  it(
    "rejects a replaced repository before spawning the Codex runtime",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 2,
        idleSessions: 1,
        shutdowns: 1,
        startups: 1,
      }),
    },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-r-"));
      const driverPath = join(root, "codex-marker.mjs");
      await writeFile(driverPath, MARKING_DRIVER_SOURCE, {
        encoding: "utf8",
        mode: 0o600,
      });
      const node = await startBuiltSessionNode({
        codexDriver: driverPath,
        root,
      });
      const { repositoryPath, sessionId } = await createBuiltIdleSession(
        node,
        "command_replaced_repository",
      );
      await rename(repositoryPath, `${repositoryPath}-original`);
      await mkdir(repositoryPath, { mode: 0o700 });

      const started = await runBuiltSessionCli(node, [
        "session",
        "start",
        sessionId,
        "--expected-revision",
        "1",
        "--command-id",
        "command_replaced_repository_start",
        "--json",
      ]);
      expect(started.code).not.toBe(0);
      const shown = await runBuiltSessionCli(node, [
        "session",
        "show",
        sessionId,
        "--json",
      ]);
      expect(shown.code, shown.stderr).toBe(0);
      expect(
        sessionShowResultSchema.parse(parseBuiltSessionResult(shown.stdout)),
      ).toMatchObject({ session: { revision: "3", state: "failed" } });
      await expect(
        access(join(node.runtimeDirectory, SPAWN_MARKER)),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await shutdownBuiltSessionNode(node)).toBe(0);
    },
  );
});
