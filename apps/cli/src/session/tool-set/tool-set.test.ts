import assert from "node:assert/strict";
import test from "node:test";

import { localNodeRequestPayloadSchema } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  scriptedCall,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

const AT = "2026-12-08T00:00:00.000Z";
/** A Session that took the Node's defaults: no saved selection. */
const DEFAULT_SESSION = {
  createdAt: AT,
  id: "session_1",
  projectId: "project_1",
  revision: "4",
  schemaVersion: 4,
  state: "running",
  updatedAt: AT,
  workspaceId: "workspace_1",
  workspaceRevision: "1",
} as const;
const SESSION = {
  ...DEFAULT_SESSION,
  mcpServers: ["docs"],
  tools: ["board"],
} as const;

const BOARD_OFFER = {
  group: "board",
  summary: "Your Workspace's board: post, claim and finish tasks, threads.",
  tools: ["board_task_list"],
} as const;

/** What the Node lists for the saved selection, and for the Node's defaults. */
const LISTINGS = {
  "node-defaults": {
    loaded: ["inbox", "secrets"],
    method: "session.tools.show",
    offered: [BOARD_OFFER],
    source: "node-defaults",
    tools: [
      "context_show",
      "session_tools_show",
      "inbox_post",
      "secret_request",
    ],
    unavailable: [],
  },
  saved: {
    loaded: ["board", "core"],
    mcpServers: ["docs"],
    method: "session.tools.show",
    offered: [],
    source: "saved",
    tools: ["context_show", "session_tools_show", "board_task_list"],
    unavailable: [],
  },
} as const;

type Shown = {
  readonly session: typeof DEFAULT_SESSION | typeof SESSION;
  readonly source: keyof typeof LISTINGS;
};

const SAVED: Shown = { session: SESSION, source: "saved" };

type RunOptions = Shown & { readonly input?: string; readonly json?: false };

const run = async (
  arguments_: readonly string[],
  { input = "", json, session, source }: RunOptions = SAVED,
) => {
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
      if (method === "session.tools.show")
        return { ok: true, result: LISTINGS[source] };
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
        value: { method: "session.show", session },
      });
    },
  };
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, overrides),
  )(
    [...(json === false ? [] : ["--json"]), "session", "tools", ...arguments_],
    "0.0.0",
    {
      stderr: (line) => stderr.push(line),
      stdin: () => Effect.succeed(input),
      stdout: (line) => stdout.push(line),
    },
  );
  return { calls, code, stderr: stderr.join(""), stdout: stdout.join("") };
};

const effectiveOf = ({
  loaded,
  offered,
  tools,
}: (typeof LISTINGS)[keyof typeof LISTINGS]) => ({
  loaded,
  offered,
  tools,
});

void test("session tools show keeps the saved selection and adds what the Node lists", async () => {
  const shown = await run(["show", SESSION.id]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout).result, {
    command: "session.tools.show",
    result: {
      effective: effectiveOf(LISTINGS.saved),
      mcpServers: ["docs"],
      sessionId: SESSION.id,
      source: "saved",
      tools: ["board"],
    },
  });
  assert.deepEqual(shown.calls, [
    { method: "session.tools.show", parameters: { sessionId: SESSION.id } },
  ]);
});

const DEFAULTS: Shown = { session: DEFAULT_SESSION, source: "node-defaults" };

void test("session tools show lists the Node's defaults for a Session with no saved selection", async () => {
  const shown = await run(["show", SESSION.id], DEFAULTS);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout).result, {
    command: "session.tools.show",
    result: {
      effective: effectiveOf(LISTINGS["node-defaults"]),
      sessionId: SESSION.id,
      source: "node-defaults",
    },
  });
});

void test("session tools show prints the source, the tools and the groups left to load", async () => {
  const defaults = await run(["show", SESSION.id], {
    ...DEFAULTS,
    json: false,
  });
  assert.equal(defaults.code, 0, defaults.stderr);
  assert.match(defaults.stdout, /Source:\s+node defaults\n/u);
  assert.match(
    defaults.stdout,
    /Tools:\s+context_show, session_tools_show, inbox_post, secret_request\n/u,
  );
  assert.match(defaults.stdout, /Can load:\s+board\n/u);
  assert.match(defaults.stdout, /MCP servers:\s+None\n/u);
  const saved = await run(["show", SESSION.id], { ...SAVED, json: false });
  assert.equal(saved.code, 0, saved.stderr);
  assert.match(saved.stdout, /Source:\s+saved: board\n/u);
  assert.match(
    saved.stdout,
    /Tools:\s+context_show, session_tools_show, board_task_list\n/u,
  );
  assert.match(saved.stdout, /Can load:\s+None\n/u);
  assert.match(saved.stdout, /MCP servers:\s+docs\n/u);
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
  const confirmed = await run(["set", "--confirm-stdin"], {
    ...SAVED,
    input: dryRun.stdout,
  });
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
