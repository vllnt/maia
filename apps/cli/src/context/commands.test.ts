import assert from "node:assert/strict";
import test from "node:test";

import type { InvocationContextShowResult } from "@maiaos/sdk";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

const unexpected = (): Promise<never> =>
  Promise.reject(new Error("The dependency should not be called."));

const projection: InvocationContextShowResult = {
  actorId: "actor_local_user",
  allowedActions: ["context.show"],
  attachmentUsed: false,
  contextRevision: "1",
  method: "context.show",
  principal: { id: "client_local", kind: "client" },
  schemaVersion: "maia.invocation-context/v1",
};

const makeDependencies = (
  overrides: Partial<CliDependencies> = {},
): CliDependencies => ({
  acknowledgeRunDelivery: unexpected,
  acquireTerminalController: unexpected,
  attachWorkspaceRepository: unexpected,
  cancelRunQuestion: unexpected,
  checkRunInbox: unexpected,
  closeTerminal: unexpected,
  createRun: unexpected,
  createSession: unexpected,
  createTerminal: unexpected,
  getReceipt: unexpected,
  interruptTurn: unexpected,
  listProjectContext: unexpected,
  listProjects: unexpected,
  listReceipts: unexpected,
  listRuns: unexpected,
  listSessionEvents: unexpected,
  listSessions: unexpected,
  listTasks: unexpected,
  listTerminalEvents: unexpected,
  listTerminals: unexpected,
  listWorkspaces: unexpected,
  openRunQuestion: unexpected,
  readStatus: unexpected,
  readTerminal: unexpected,
  recordProjectContext: unexpected,
  registerProject: unexpected,
  releaseTerminalController: unexpected,
  replyRunQuestion: unexpected,
  requestTerminalController: unexpected,
  resizeTerminal: unexpected,
  sendTurn: unexpected,
  settleRunDispatchTerminal: unexpected,
  showAttachedCurrentContext: unexpected,
  showCurrentContext: unexpected,
  showDispatch: unexpected,
  showProject: unexpected,
  showProjectContext: unexpected,
  showRun: unexpected,
  showSession: unexpected,
  showTask: unexpected,
  showTerminal: unexpected,
  showTerminalControllerRequest: unexpected,
  showTurn: unexpected,
  showWorkspace: unexpected,
  signalTerminal: unexpected,
  startSession: unexpected,
  writeTerminalInput: unexpected,
  ...overrides,
});

const captureIo = () => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

void test("prints a compact deterministic context.show JSON projection", async () => {
  const capture = captureIo();
  const cli = makeCli(
    makeDependencies({
      showCurrentContext: () =>
        Promise.resolve({ ok: true, value: projection }),
    }),
  );
  assert.equal(
    await cli(["context", "show", "--json"], "0.0.0", capture.io),
    0,
  );
  const output = capture.stdout.join("");
  assert.ok(Buffer.byteLength(output, "utf8") <= 2048);
  assert.deepEqual(JSON.parse(output), {
    ok: true,
    result: {
      actorId: "actor_local_user",
      allowedActions: ["context.show"],
      command: "context.show",
      contextRevision: "1",
      principal: { id: "client_local", kind: "client" },
    },
  });
  assert.doesNotMatch(
    output,
    /attachmentUsed|schemaVersion|related|secret|nodeId|node_local/u,
  );
  assert.deepEqual(capture.stderr, []);
});

void test("prints a bounded attached Session projection without private authority", async () => {
  const capture = captureIo();
  const attached: InvocationContextShowResult = {
    actorId: "actor_local_user",
    allowedActions: ["context.show"],
    attachmentUsed: true,
    contextRevision: "7",
    expiresAt: "2026-08-21T13:15:00.000Z",
    issuedAt: "2026-08-21T13:00:00.000Z",
    method: "context.show",
    principal: { id: "session_attached", kind: "session" },
    related: {
      sessionId: "session_attached",
      workspaceId: "workspace_attached",
    },
    schemaVersion: "maia.invocation-context/v1",
  };
  const cli = makeCli(
    makeDependencies({
      showAttachedCurrentContext: () =>
        Promise.resolve({ ok: true, value: attached }),
    }),
  );
  assert.equal(
    await cli(["context", "show", "--attached", "--json"], "0.0.0", capture.io),
    0,
  );
  const output = capture.stdout.join("");
  assert.ok(Buffer.byteLength(output, "utf8") <= 2048);
  assert.deepEqual(JSON.parse(output), {
    ok: true,
    result: {
      actorId: "actor_local_user",
      allowedActions: ["context.show"],
      command: "context.show",
      contextRevision: "7",
      expiresAt: attached.expiresAt,
      principal: { id: "session_attached", kind: "session" },
      related: attached.related,
    },
  });
  assert.doesNotMatch(
    output,
    /attachmentUsed|schemaVersion|issuedAt|credential|digest|locator|descriptor|process_owner|nodeId/u,
  );
  assert.deepEqual(capture.stderr, []);
});

void test("prints human TSV without a node identity", async () => {
  const capture = captureIo();
  const cli = makeCli(
    makeDependencies({
      showCurrentContext: () =>
        Promise.resolve({ ok: true, value: projection }),
    }),
  );
  assert.equal(await cli(["context", "show"], "0.0.0", capture.io), 0);
  assert.equal(
    capture.stdout.join(""),
    "client\tclient_local\tactor_local_user\n",
  );
  assert.doesNotMatch(capture.stdout.join(""), /node_local|nodeId/u);
  assert.deepEqual(capture.stderr, []);
});

void test("rejects identity selectors and unknown options", async () => {
  const capture = captureIo();
  const cli = makeCli(makeDependencies());
  assert.equal(
    await cli(
      ["context", "show", "--session-id", "session_01", "--json"],
      "0.0.0",
      capture.io,
    ),
    64,
  );
  assert.match(
    capture.stderr.join(""),
    /does not accept additional arguments/u,
  );
});

void test("rejects descriptor, credential, and identity selectors beside attached opt-in", async () => {
  await Promise.all(
    ["--fd", "--credential", "--attachment-id", "--session-id"].map(
      async (option) => {
        const capture = captureIo();
        const cli = makeCli(makeDependencies());
        assert.equal(
          await cli(
            ["context", "show", "--attached", option, "spoofed", "--json"],
            "0.0.0",
            capture.io,
          ),
          64,
        );
        assert.match(
          capture.stderr.join(""),
          /does not accept additional arguments/u,
        );
      },
    ),
  );
});

void test("maps an unreachable node to node_context_unavailable", async () => {
  const capture = captureIo();
  const cli = makeCli(
    makeDependencies({
      showCurrentContext: () =>
        Promise.resolve({
          error: {
            code: "node_context_unavailable",
            message: "The authenticated Maia node is unavailable.",
            retryable: true,
          },
          ok: false,
        }),
    }),
  );
  assert.equal(
    await cli(["context", "show", "--json"], "0.0.0", capture.io),
    69,
  );
  assert.deepEqual(JSON.parse(capture.stderr.join("")), {
    error: {
      code: "node_context_unavailable",
      message: "The authenticated Maia node is unavailable.",
      retryable: true,
    },
    ok: false,
  });
});
