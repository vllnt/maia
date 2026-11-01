import assert from "node:assert/strict";
import test from "node:test";

import type { ReceiptListParameters, ReceiptListResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliDependencies, CliIo } from "../command-line/index.js";
import { runWithCliServices, unexpected } from "../testing/cli.js";

import { runReceiptList, runReceiptShow } from "./command.js";

const recordedAt = "2026-08-15T12:00:00.000Z";

const listedReceipt = {
  commandId: "command_01",
  createdAt: recordedAt,
  method: "run.inbox.ack",
  receiptId: "receipt_01",
  state: "succeeded" as const,
  target: { id: "mailbox_01", type: "orchestration-mailbox" },
} as const satisfies ReceiptListResult["items"][number];

const createIo = () => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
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

void test("parses and renders a receipt lookup beside its command", async () => {
  const capture = createIo();
  let observedCommandId = "";
  const dependencies = makeDependencies({
    getReceipt: (commandId) => {
      observedCommandId = commandId;
      return Effect.succeed({
        ok: true,
        value: {
          method: "receipt.get",
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "1",
            commandId,
            createdAt: "2026-08-09T20:00:00.000Z",
            eventCursor: "1",
            method: "project.register",
            receiptId: "receipt_01",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: "project_01", type: "project" },
            updatedAt: "2026-08-09T20:00:00.000Z",
          },
          result: { projectId: "project_01" },
        },
      });
    },
  });

  assert.equal(
    await runWithCliServices(
      runReceiptShow(["command_01"], {
        dependencies,
        io: capture.io,
        json: true,
        version: "0.0.0",
      }),
    ),
    0,
  );
  assert.equal(observedCommandId, "command_01");
  const parsed = JSON.parse(capture.stdout.join("")) as {
    readonly result: {
      readonly command: string;
      readonly result: { readonly result: unknown };
    };
  };
  assert.equal(parsed.result.command, "receipt.show");
  assert.deepEqual(parsed.result.result.result, { projectId: "project_01" });
  assert.deepEqual(capture.stderr, []);
});

void test("lists receipts through listReceipts with the default page size", async () => {
  const capture = createIo();
  let observed: ReceiptListParameters | undefined;
  const dependencies = makeDependencies({
    listReceipts: (parameters) => {
      observed = parameters;
      return Effect.succeed({
        ok: true,
        value: {
          items: [listedReceipt],
          method: "receipt.list",
          nextCursor: "cursor_02",
        },
      });
    },
  });

  assert.equal(
    await runWithCliServices(
      runReceiptList([], {
        dependencies,
        io: capture.io,
        json: true,
        version: "0.0.0",
      }),
    ),
    0,
  );
  assert.deepEqual(observed, { limit: 8 });
  const parsed = JSON.parse(capture.stdout.join("")) as {
    readonly result: {
      readonly command: string;
      readonly count: number;
      readonly items: readonly unknown[];
      readonly nextCursor: string;
      readonly result?: unknown;
    };
  };
  assert.equal(parsed.result.command, "receipt.list");
  assert.equal(parsed.result.count, 1);
  assert.equal(parsed.result.nextCursor, "cursor_02");
  assert.equal("result" in parsed.result, false);
  assert.doesNotMatch(
    capture.stdout.join(""),
    /requestDigest|rootPath|"result":\{"items"/u,
  );
  assert.deepEqual(capture.stderr, []);
});

void test("forwards bounded receipt list filters to listReceipts", async () => {
  let observed: ReceiptListParameters | undefined;
  const dependencies = makeDependencies({
    listReceipts: (parameters) => {
      observed = parameters;
      return Effect.succeed({
        ok: true,
        value: { items: [], method: "receipt.list" },
      });
    },
  });

  assert.equal(
    await runWithCliServices(
      runReceiptList(
        [
          "--limit",
          "1",
          "--after",
          "cursor_01",
          "--actor",
          "actor_local_user",
          "--method",
          "run.inbox.ack",
          "--since",
          recordedAt,
          "--until",
          recordedAt,
        ],
        {
          dependencies,
          io: createIo().io,
          json: true,
          version: "0.0.0",
        },
      ),
    ),
    0,
  );
  assert.deepEqual(observed, {
    actor: "actor_local_user",
    afterCursor: "cursor_01",
    limit: 1,
    method: "run.inbox.ack",
    since: recordedAt,
    until: recordedAt,
  });
});

void test("rejects receipt list page sizes outside 1..32 before I/O", async () => {
  const dependencies = makeDependencies();
  await Promise.all(
    ["0", "33"].map(async (limit) => {
      const capture = createIo();
      await assert.rejects(
        runWithCliServices(
          runReceiptList(["--limit", limit], {
            dependencies,
            io: capture.io,
            json: true,
            version: "0.0.0",
          }),
        ),
        (error: unknown) =>
          error instanceof Error &&
          error.message === "Option '--limit' must be an integer from 1 to 32.",
      );
      assert.deepEqual(capture.stdout, []);
    }),
  );
});

void test("prints compact human TSV without result, digest, or paths", async () => {
  const capture = createIo();
  const dependencies = makeDependencies({
    listReceipts: () =>
      Effect.succeed({
        ok: true,
        value: {
          items: [listedReceipt],
          method: "receipt.list",
          nextCursor: "cursor_02",
        },
      }),
  });

  assert.equal(
    await runWithCliServices(
      runReceiptList([], {
        dependencies,
        io: capture.io,
        json: false,
        version: "0.0.0",
      }),
    ),
    0,
  );
  assert.equal(
    capture.stdout.join(""),
    [
      "COMMAND     METHOD         STATE      TARGET                 TARGET ID",
      "command_01  run.inbox.ack  succeeded  orchestration-mailbox  mailbox_01",
      "next: --after cursor_02",
      "",
    ].join("\n"),
  );
  assert.doesNotMatch(
    capture.stdout.join(""),
    /\{|result|requestDigest|rootPath|createdAt/u,
  );
});

void test("renders a pruned receipt event as a text suffix", async () => {
  const capture = createIo();
  const dependencies = makeDependencies({
    getReceipt: (commandId) =>
      Effect.succeed({
        ok: true,
        value: {
          eventsPruned: true,
          method: "receipt.get",
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "1",
            commandId,
            createdAt: "2026-08-09T20:00:00.000Z",
            eventCursor: "1",
            method: "project.register",
            receiptId: "receipt_01",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: "project_01", type: "project" },
            updatedAt: "2026-08-09T20:00:00.000Z",
          },
          result: {},
        },
      }),
  });
  await runWithCliServices(
    runReceiptShow(["command_01"], {
      dependencies,
      io: capture.io,
      json: false,
      version: "0.0.0",
    }),
  );
  assert.equal(
    capture.stdout.join(""),
    "receipt_01\tsucceeded\tproject:project_01\tevents-pruned\n",
  );
});
