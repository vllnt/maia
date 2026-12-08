import assert from "node:assert/strict";
import test from "node:test";

import { localNodeRequestPayloadSchema } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliDependencies } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  scriptedCall,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const AT = "2026-12-08T00:00:00.000Z";
const SESSION = {
  createdAt: AT,
  id: "session_1",
  mcpServers: ["docs"],
  projectId: "project_1",
  revision: "4",
  schemaVersion: 4,
  state: "running",
  tools: ["board"],
  updatedAt: AT,
  workspaceId: "workspace_1",
  workspaceRevision: "1",
} as const;

const run = async (arguments_: readonly string[], input = "") => {
  const calls: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const overrides: Partial<CliDependencies> = {
    ...NO_REMOTE_NODES,
    call: scriptedCall((payload) => {
      const resolved = exactReference(payload);
      if (resolved !== undefined) return resolved;
      calls.push(payload);
      const { method, parameters } =
        localNodeRequestPayloadSchema.parse(payload);
      if (method === "session.tools.set.preview")
        return {
          ok: true,
          result: {
            ...parameters,
            current: { mcpServers: SESSION.mcpServers, tools: SESSION.tools },
            expectedRevision: SESSION.revision,
            inputDigest: "d".repeat(64),
            method,
            proof: "p".repeat(43),
            validUntil: "2026-12-08T00:00:30.000Z",
          },
        };
      if (method !== "session.tools.set.confirm")
        throw new Error(`Unexpected method: ${method}`);
      return {
        ok: true,
        result: {
          delivery: "new",
          method,
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "5",
            commandId: parameters.commandId,
            createdAt: AT,
            eventCursor: "9",
            method,
            receiptId: "receipt_tools",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: SESSION.id, type: "session" },
            updatedAt: AT,
          },
          session: { ...SESSION, mcpServers: [], revision: "5", tools: [] },
        },
      };
    }),
    showSession: (id) => {
      assert.equal(id, SESSION.id);
      return Effect.succeed({
        ok: true,
        value: { method: "session.show", session: SESSION },
      });
    },
  };
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, overrides),
  )(["--json", "session", "tools", ...arguments_], "0.0.0", {
    stderr: (line) => stderr.push(line),
    stdin: () => Effect.succeed(input),
    stdout: (line) => stdout.push(line),
  });
  return { calls, code, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("session tools show projects the saved selection", async () => {
  const shown = await run(["show", SESSION.id]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout).result, {
    command: "session.tools.show",
    result: { mcpServers: ["docs"], sessionId: SESSION.id, tools: ["board"] },
  });
  assert.deepEqual(shown.calls, []);
});

void test("session tools set writes only after confirmation and carries the exact preview", async () => {
  const set = [
    "set",
    SESSION.id,
    "--tools",
    "core",
    "--clear-mcp",
    "--command-id",
    "cmd_tools",
  ];
  const dryRun = await run([...set, "--dry-run"]);
  assert.equal(dryRun.code, 0, dryRun.stderr);
  const change = { mcpServers: [], tools: [] };
  const parameters = { change, commandId: "cmd_tools", sessionId: SESSION.id };
  assert.deepEqual(dryRun.calls, [
    { method: "session.tools.set.preview", parameters },
  ]);
  const confirmed = await run(["set", "--confirm-stdin"], dryRun.stdout);
  assert.equal(confirmed.code, 0, confirmed.stderr);
  assert.deepEqual(confirmed.calls, [
    {
      method: "session.tools.set.confirm",
      parameters: {
        ...parameters,
        expectedRevision: SESSION.revision,
        inputDigest: "d".repeat(64),
        proof: "p".repeat(43),
        validUntil: "2026-12-08T00:00:30.000Z",
      },
    },
  ]);
  assert.equal(
    JSON.parse(confirmed.stdout).result.result.receipt.receiptId,
    "receipt_tools",
  );
});
