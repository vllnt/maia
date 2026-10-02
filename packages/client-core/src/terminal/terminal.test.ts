import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  scriptedClient,
  type ScriptedRequest,
} from "../testing/scripted-client.js";

import {
  makeTerminalClientService,
  scanLatestTerminal,
  timeoutReasonForTerminalOperation,
} from "./terminal.js";
import { unavailableTerminalClient } from "./unavailable.js";

const recordedAt = "2026-08-11T22:00:00.000Z";
const capability = {
  assumption: "cooperative_unsandboxed_local_user_code_may_include_automation",
  hardContainment: false,
  limits: {
    cpuTime: "unavailable",
    memory: "unavailable",
    processCount: "unavailable",
    survivorCleanup: "unavailable",
    wallTime: "cooperative",
  },
  measurementSources: {
    host: "process_host",
    knownMembers: "darwin_descendant_snapshot",
  },
  releaseQualified: false,
  revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1",
  sourceCandidate: true,
  tier: "local_user_interactive_terminal",
};
const liveTerminal = (id: string) => ({
  capability,
  chunkHead: "0",
  cleanup: { semantic: "known_identity_members", state: "pending" },
  createdAt: recordedAt,
  eventHead: "1",
  generation: 1,
  id,
  mutationHead: "1",
  projectId: "project_01",
  revision: "1",
  schemaVersion: "maia.terminal-session/v1alpha1",
  state: "running",
  updatedAt: recordedAt,
  viewport: { columns: 120, rows: 40 },
  workspaceId: "workspace_01",
  workspaceRevision: "1",
});
const exitedTerminal = (id: string) => ({
  ...liveTerminal(id),
  exit: { code: 0, observedAt: recordedAt },
  state: "exited",
});
const unavailableTerminal = (id: string) => ({
  chunkHead: "0",
  createdAt: recordedAt,
  id,
  projectId: "project_01",
  revision: "1",
  schemaVersion: 1,
  state: "unavailable",
  unavailability: {
    code: "terminal_containment_unsupported",
    platform: "darwin",
  },
  updatedAt: recordedAt,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
});
const write = {
  bytesBase64: Buffer.from("pwd\n").toString("base64"),
  commandId: "command_write_01",
  controller: {
    epoch: "1",
    expiresAt: recordedAt,
    id: "controller_01",
    revision: "1",
    terminalGeneration: 1,
    terminalId: "terminal_01",
  },
  expectedTerminalRevision: "1",
  inputId: "input_01",
  inputSequence: 1,
  terminalId: "terminal_01",
};
/** Answers `terminal.list` with each page in turn, counting the reads. */
const listing = (pages: readonly unknown[]) => {
  const requests: ScriptedRequest[] = [];
  const service = makeTerminalClientService(
    scriptedClient((request) => {
      requests.push(request);
      return Effect.succeed(pages[requests.length - 1]);
    }),
  );
  return { requests, service };
};

void test("the terminal service exposes only the active public methods", () => {
  assert.deepEqual(Object.keys(unavailableTerminalClient).sort(), [
    "acquireController",
    "close",
    "create",
    "list",
    "listEvents",
    "read",
    "releaseController",
    "requestController",
    "resize",
    "show",
    "showControllerRequest",
    "signal",
    "write",
  ]);
  assert.equal("attachObserver" in unavailableTerminalClient, false);
  assert.equal("renewController" in unavailableTerminalClient, false);
  assert.equal("restart" in unavailableTerminalClient, false);
});

void test("Effect interruption reaches the SDK request AbortSignal", async () => {
  let observedSignal: AbortSignal | undefined;
  const client = scriptedClient((request) => {
    observedSignal = request.signal;
    return Effect.never;
  });
  const controller = new AbortController();
  const result = Effect.runPromiseExit(
    makeTerminalClientService(client).list({
      afterCursor: "0",
      limit: 1,
      workspaceId: "workspace-1",
    }),
    { signal: controller.signal },
  );
  controller.abort();
  const exit = await result;
  assert.equal(exit._tag, "Failure");
  assert.equal(observedSignal?.aborted, true);
});

void test("post-dispatch cancellation keeps an unknown mutation outcome", async () => {
  const methods: string[] = [];
  const service = makeTerminalClientService(
    scriptedClient((request) => {
      methods.push(request.method);
      return Effect.fail(
        new MaiaClientError("cancelled", "cancelled", {
          cause: { reason: "outcome_unknown" },
        }),
      );
    }),
  );
  const error = await Effect.runPromise(Effect.flip(service.write(write)));
  assert.deepEqual(methods, ["terminal.input.write"]);
  assert.equal(error.reason, "outcome_unknown");
  assert.equal(timeoutReasonForTerminalOperation("read"), "timed_out");
  assert.equal(
    timeoutReasonForTerminalOperation("input.write"),
    "outcome_unknown",
  );
});

void test("latest-terminal scan traverses ascending pages in one bounded Effect", async () => {
  const { requests, service } = listing([
    {
      items: [
        exitedTerminal("terminal_old"),
        unavailableTerminal("terminal_unavailable"),
      ],
      method: "terminal.list",
      nextCursor: "2",
    },
    {
      items: [liveTerminal("terminal_new")],
      method: "terminal.list",
    },
  ]);
  const terminal = await Effect.runPromise(
    scanLatestTerminal(service, { workspaceId: "workspace_01" }),
  );
  assert.equal(terminal?.id, "terminal_new");
  assert.deepEqual(
    requests.map(({ method, parameters }) => ({ method, parameters })),
    [
      {
        method: "terminal.list",
        parameters: {
          afterCursor: "0",
          limit: 100,
          workspaceId: "workspace_01",
        },
      },
      {
        method: "terminal.list",
        parameters: {
          afterCursor: "2",
          limit: 100,
          workspaceId: "workspace_01",
        },
      },
    ],
  );
});

void test("latest-terminal scan fails at four pages and is interruptible once", async () => {
  const bounded = listing(
    Array.from({ length: 5 }, (_, page) => ({
      items: [],
      method: "terminal.list",
      nextCursor: String(page + 1),
    })),
  );
  const error = await Effect.runPromise(
    Effect.flip(
      scanLatestTerminal(bounded.service, { workspaceId: "workspace_01" }),
    ),
  );
  assert.equal(error.reason, "bounds_exceeded");
  assert.equal(bounded.requests.length, 4);

  let interruptedCalls = 0;
  const interrupted = makeTerminalClientService(
    scriptedClient(() => {
      interruptedCalls += 1;
      return Effect.never;
    }),
  );
  const controller = new AbortController();
  const result = Effect.runPromiseExit(
    scanLatestTerminal(interrupted, { workspaceId: "workspace_01" }),
    { signal: controller.signal },
  );
  controller.abort();
  const exit = await result;
  assert.equal(exit._tag, "Failure");
  assert.equal(interruptedCalls, 1);
});
