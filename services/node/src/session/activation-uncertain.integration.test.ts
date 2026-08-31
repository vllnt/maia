import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  sessionEventsListResultSchema,
  sessionShowResultSchema,
} from "@maiaos/protocol";
import { expect, it } from "vitest";

import { waitForSessionTestFile } from "./testing/activation-waiter.js";
import {
  builtSessionTestBudgetMs,
  crashBuiltSessionNode,
  describeStrongBuiltSession,
  parseBuiltSessionResult,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "./testing/built-session-node.js";
import { createBuiltIdleSession } from "./testing/session-fixture.js";

const RECEIVED_BARRIER = "codex-thread-start-received.barrier";
const RECONCILIATION_BARRIER = "session-reconciliation.barrier";

const HANGING_DRIVER_SOURCE = `
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
let buffer = "";
let initialized = false;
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
    if (value.method === "thread/start") {
      const finalPath = join(process.cwd(), "${RECEIVED_BARRIER}");
      const temporaryPath = finalPath + ".tmp";
      writeFileSync(temporaryPath, "received\\n", { flag: "wx", mode: 0o600 });
      renameSync(temporaryPath, finalPath);
    }
  }
});
setInterval(() => undefined, 1000);
`;

describeStrongBuiltSession("built uncertain Codex activation recovery", () => {
  it(
    "never replays thread/start after the node dies with an unknown outcome",
    {
      timeout: builtSessionTestBudgetMs({
        barrierWaits: 2,
        cliCalls: 4,
        crashWaits: 1,
        idleSessions: 1,
        shutdowns: 1,
        startups: 2,
      }),
    },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-u-"));
      const driverPath = join(root, "codex-driver.mjs");
      await writeFile(driverPath, HANGING_DRIVER_SOURCE, {
        encoding: "utf8",
        mode: 0o600,
      });
      const node = await startBuiltSessionNode({
        codexDriver: driverPath,
        root,
      });
      const { sessionId } = await createBuiltIdleSession(
        node,
        "command_uncertain",
      );
      const started = await runBuiltSessionCli(node, [
        "session",
        "start",
        sessionId,
        "--expected-revision",
        "1",
        "--command-id",
        "command_uncertain_start",
        "--json",
      ]);
      expect(started.code, started.stderr).toBe(0);
      await waitForSessionTestFile(node, RECEIVED_BARRIER);
      expect(await crashBuiltSessionNode(node)).toBeNull();
      await rm(join(node.runtimeDirectory, RECEIVED_BARRIER), { force: true });

      const restarted = await startBuiltSessionNode({
        codexDriver: driverPath,
        reconciliationBarrier: true,
        root,
      });
      await waitForSessionTestFile(restarted, RECONCILIATION_BARRIER);
      const shown = await runBuiltSessionCli(restarted, [
        "session",
        "show",
        sessionId,
        "--json",
      ]);
      expect(shown.code, shown.stderr).toBe(0);
      expect(
        sessionShowResultSchema.parse(parseBuiltSessionResult(shown.stdout)),
      ).toMatchObject({ session: { revision: "3", state: "failed" } });
      const events = await runBuiltSessionCli(restarted, [
        "session",
        "events",
        sessionId,
        "--limit",
        "8",
        "--json",
      ]);
      const listed = sessionEventsListResultSchema.parse(
        parseBuiltSessionResult(events.stdout),
      );
      expect(listed.items.at(-1)).toMatchObject({
        eventType: "session.runtime.failed",
        payload: {
          profile: "codex",
          reason: "activation_outcome_unknown",
          runtime: "codex",
        },
      });
      expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
    },
  );
});
