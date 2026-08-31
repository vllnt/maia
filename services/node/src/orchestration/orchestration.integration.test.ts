import { Buffer } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectLocalNode } from "@maiaos/sdk/node";
import { afterEach, expect, it } from "vitest";

import {
  builtSessionTestBudgetMs,
  crashBuiltSessionNode,
  describeStrongBuiltSession,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "../session/testing/built-session-node.js";
import { initializeSessionGitRepository } from "../session/testing/git-repository.js";

const repositoryParents = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...repositoryParents].map((path) =>
      rm(path, { force: true, recursive: true }),
    ),
  );
  repositoryParents.clear();
});

const connectClient = async (root: string) => {
  const connection = await connectLocalNode({
    profile: "default",
    runtimeRootOverride: root,
  });
  return connection.client;
};

const expectBoundedJson = (
  output: { readonly stderr: string; readonly stdout: string },
  maximumBytes: number,
): void => {
  expect(output.stderr).toBe("");
  expect(Buffer.byteLength(output.stdout, "utf8")).toBeLessThanOrEqual(
    maximumBytes,
  );
};

type CompactInboxAck = {
  readonly command: "run.inbox.ack";
  readonly delivery: { readonly deliveryId: string };
  readonly mailboxRevision: string;
  readonly receipt: { readonly state: string };
};

const parseCompactInboxAck = (output: string): CompactInboxAck => {
  const envelope = JSON.parse(output.trim()) as {
    readonly result: CompactInboxAck;
  };
  return envelope.result;
};

describeStrongBuiltSession("built local-v1 orchestration", () => {
  it(
    "redelivers across restart, resumes a Question, and settles idempotently",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 8,
        gitCommands: 5,
        sdkCalls: 12,
        shutdowns: 2,
        startups: 3,
      }),
    },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-o-"));
      const node = await startBuiltSessionNode({ root });
      const repositoryParent = await mkdtemp(
        join(tmpdir(), "maia-orchestration-"),
      );
      repositoryParents.add(repositoryParent);
      const repositoryRoot =
        await initializeSessionGitRepository(repositoryParent);
      const client = await connectClient(node.root);
      const registered = await client.registerProject(
        {
          commandId: "command_orchestration_project",
          expectedRevision: "0",
          name: "Orchestration",
          rootPath: repositoryRoot,
        },
        { messageId: "request_orchestration_project" },
      );
      const terminal = await client.createTerminal(
        {
          commandId: "command_orchestration_terminal",
          expectedRevision: "0",
          workspaceId: registered.workspace.id,
        },
        { messageId: "request_orchestration_terminal" },
      );
      if (!("accepted" in terminal) || terminal.accepted) {
        throw new Error("Expected the unavailable Terminal create result.");
      }
      const graph = {
        dispatchTaskKey: "dispatch",
        rootTaskKey: "root",
        tasks: [
          {
            clientKey: "root",
            dependsOn: ["dispatch", "audit"],
            objective: "Coordinate the bounded run",
          },
          {
            clientKey: "dispatch",
            dependsOn: [],
            objective: "Inspect the same objective",
          },
          {
            clientKey: "audit",
            dependsOn: [],
            objective: "Inspect the same objective",
          },
        ],
      } as const;
      const createdOutput = await runBuiltSessionCli(
        node,
        [
          "run",
          "create",
          registered.workspace.id,
          terminal.terminal.id,
          "--graph-stdin",
          "--command-id",
          "command_orchestration_run",
          "--json",
        ],
        JSON.stringify(graph),
      );
      expect(createdOutput.code, createdOutput.stderr).toBe(0);
      expectBoundedJson(createdOutput, 32 * 1024);
      const compactCreated = (
        JSON.parse(createdOutput.stdout) as {
          readonly result: {
            readonly aggregate: {
              readonly dispatch: {
                readonly id: string;
                readonly revision: string;
              };
              readonly run: { readonly id: string; readonly revision: string };
            };
            readonly initialDelivery: { readonly deliveryId: string };
          };
        }
      ).result;
      const created = await client.showOrchestrationRun(
        { runId: compactCreated.aggregate.run.id },
        { messageId: "request_orchestration_create_lossless" },
      );
      const taskByKey = new Map(
        created.aggregate.tasks.map((task) => [task.clientKey, task]),
      );
      const rootTask = taskByKey.get("root");
      const dispatchTask = taskByKey.get("dispatch");
      const auditTask = taskByKey.get("audit");
      expect(rootTask).toBeDefined();
      expect(dispatchTask).toBeDefined();
      expect(auditTask).toBeDefined();
      expect(rootTask?.dependencyTaskIds).toEqual([
        dispatchTask?.id,
        auditTask?.id,
      ]);

      const dispatchOwner = {
        id: created.aggregate.dispatch.id,
        kind: "dispatch" as const,
      };
      const firstCheck = await client.checkOrchestrationInbox(
        {
          coordinatorEpoch: 1,
          limit: 8,
          owner: dispatchOwner,
          runId: created.aggregate.run.id,
        },
        { messageId: "request_orchestration_check_before_crash" },
      );
      expect(firstCheck.items).toHaveLength(1);
      expect(firstCheck.items[0]?.attemptCount).toBe(1);

      expect(await crashBuiltSessionNode(node)).toBeNull();
      expect(node.child.signalCode).toBe("SIGKILL");
      const restarted = await startBuiltSessionNode({ root: node.root });
      const restartedClient = await connectClient(restarted.root);
      const redelivered = await restartedClient.checkOrchestrationInbox(
        {
          coordinatorEpoch: 1,
          limit: 8,
          owner: dispatchOwner,
          runId: created.aggregate.run.id,
        },
        { messageId: "request_orchestration_check_after_crash" },
      );
      expect(redelivered.items[0]).toMatchObject({
        attemptCount: 2,
        id: compactCreated.initialDelivery.deliveryId,
        state: "pending",
      });

      const ackOutput = await runBuiltSessionCli(restarted, [
        "run",
        "inbox",
        "ack",
        created.aggregate.run.id,
        "--owner",
        "dispatch",
        "--owner-id",
        created.aggregate.dispatch.id,
        "--delivery-id",
        compactCreated.initialDelivery.deliveryId,
        "--expected-mailbox-revision",
        redelivered.mailbox.revision,
        "--coordinator-epoch",
        "1",
        "--command-id",
        "command_orchestration_ack",
        "--json",
      ]);
      expect(ackOutput.code, ackOutput.stderr).toBe(0);
      expectBoundedJson(ackOutput, 768);
      const acknowledged = parseCompactInboxAck(ackOutput.stdout);
      expect(acknowledged.command).toBe("run.inbox.ack");
      expect(acknowledged.delivery.deliveryId).toBe(
        compactCreated.initialDelivery.deliveryId,
      );
      expect(acknowledged.receipt.state).toBe("succeeded");
      expect(acknowledged.mailboxRevision).toEqual(expect.any(String));

      const openOutput = await runBuiltSessionCli(
        restarted,
        [
          "run",
          "question",
          "open",
          created.aggregate.run.id,
          created.aggregate.dispatch.id,
          "--subject",
          "Choose the bounded path",
          "--body-stdin",
          "--expected-run-revision",
          created.aggregate.run.revision,
          "--expected-dispatch-revision",
          created.aggregate.dispatch.revision,
          "--coordinator-epoch",
          "1",
          "--command-id",
          "command_orchestration_question",
          "--json",
        ],
        "Should this Dispatch continue?",
      );
      expect(openOutput.code, openOutput.stderr).toBe(0);
      expectBoundedJson(openOutput, 32 * 1024);
      const opened = (
        JSON.parse(openOutput.stdout) as {
          readonly result: {
            readonly aggregate: {
              readonly dispatch: {
                readonly id: string;
                readonly revision: string;
              };
              readonly question?: {
                readonly id: string;
                readonly revision: string;
              };
              readonly run: {
                readonly id: string;
                readonly revision: string;
                readonly state: string;
              };
            };
          };
        }
      ).result;
      expect(opened.aggregate.run.state).toBe("waiting-question");
      const question = opened.aggregate.question;
      expect(question).toBeDefined();
      if (question === undefined)
        throw new Error("Question was not persisted.");

      const runInbox = await restartedClient.checkOrchestrationInbox(
        {
          coordinatorEpoch: 1,
          limit: 8,
          owner: { id: opened.aggregate.run.id, kind: "run" },
          runId: opened.aggregate.run.id,
        },
        { messageId: "request_orchestration_question_check" },
      );
      expect(runInbox.items[0]?.message).toMatchObject({
        questionId: question.id,
        type: "question",
      });

      const replyOutput = await runBuiltSessionCli(
        restarted,
        [
          "run",
          "question",
          "reply",
          opened.aggregate.run.id,
          opened.aggregate.dispatch.id,
          question.id,
          "--answer-stdin",
          "--expected-run-revision",
          opened.aggregate.run.revision,
          "--expected-dispatch-revision",
          opened.aggregate.dispatch.revision,
          "--expected-question-revision",
          question.revision,
          "--coordinator-epoch",
          "1",
          "--command-id",
          "command_orchestration_reply",
          "--json",
        ],
        "Continue with fail-closed settlement.",
      );
      expect(replyOutput.code, replyOutput.stderr).toBe(0);
      expectBoundedJson(replyOutput, 32 * 1024);
      const replied = (
        JSON.parse(replyOutput.stdout) as {
          readonly result: {
            readonly aggregate: {
              readonly dispatch: {
                readonly id: string;
                readonly revision: string;
                readonly state: string;
              };
              readonly question?: { readonly state: string };
              readonly run: {
                readonly id: string;
                readonly revision: string;
                readonly state: string;
              };
            };
          };
        }
      ).result;
      expect(replied.aggregate).toMatchObject({
        dispatch: { state: "active" },
        question: { state: "answered" },
        run: { state: "active" },
      });
      await expect(
        restartedClient.cancelOrchestrationQuestion(
          {
            commandId: "command_orchestration_cancel_lost_race",
            coordinatorEpoch: 1,
            dispatchId: opened.aggregate.dispatch.id,
            expectedDispatchRevision: opened.aggregate.dispatch.revision,
            expectedQuestionRevision: question.revision,
            expectedRunRevision: opened.aggregate.run.revision,
            questionId: question.id,
            runId: opened.aggregate.run.id,
          },
          { messageId: "request_orchestration_cancel_lost_race" },
        ),
      ).rejects.toMatchObject({
        code: "remote_error",
        remoteError: { code: "storage_conflict" },
      });

      const settlementParameters = {
        commandId: "command_orchestration_settle",
        coordinatorEpoch: 1 as const,
        dispatchId: replied.aggregate.dispatch.id,
        expectedDispatchRevision: replied.aggregate.dispatch.revision,
        expectedRunRevision: replied.aggregate.run.revision,
        runId: replied.aggregate.run.id,
      };
      const settled = await restartedClient.settleOrchestrationDispatchTerminal(
        settlementParameters,
        { messageId: "request_orchestration_settle" },
      );
      const duplicate =
        await restartedClient.settleOrchestrationDispatchTerminal(
          settlementParameters,
          { messageId: "request_orchestration_settle_duplicate" },
        );
      expect(settled.aggregate.run.state).toBe("failed");
      expect(duplicate.receipt.receiptId).toBe(settled.receipt.receiptId);
      expect(duplicate.delivery.id).toBe(settled.delivery.id);

      expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
      const settledRestart = await startBuiltSessionNode({
        root: restarted.root,
      });
      const settledRestartClient = await connectClient(settledRestart.root);
      const showOutput = await runBuiltSessionCli(settledRestart, [
        "run",
        "show",
        settled.aggregate.run.id,
        "--json",
      ]);
      expect(showOutput.code, showOutput.stderr).toBe(0);
      expectBoundedJson(showOutput, 32 * 1024);
      const shownCompact = (
        JSON.parse(showOutput.stdout) as {
          readonly result: {
            readonly aggregate: {
              readonly dispatch: {
                readonly failure?: {
                  readonly code: string;
                  readonly platform: string;
                };
                readonly state: string;
              };
              readonly taskCount: number;
            };
            readonly command: string;
          };
        }
      ).result;
      expect(shownCompact.command).toBe("run.show");
      expect(shownCompact.aggregate.taskCount).toBe(
        settled.aggregate.tasks.length,
      );
      const shown = await settledRestartClient.showOrchestrationRun(
        { runId: settled.aggregate.run.id },
        { messageId: "request_orchestration_show_lossless" },
      );
      expect(shown.aggregate.tasks).toEqual(settled.aggregate.tasks);
      if (
        shown.aggregate.dispatch.state !== "failed" ||
        settled.aggregate.dispatch.state !== "failed"
      ) {
        throw new Error("The settled Dispatch did not retain failed state.");
      }
      expect(shown.aggregate.dispatch.failure).toEqual(
        settled.aggregate.dispatch.failure,
      );
      expect(await shutdownBuiltSessionNode(settledRestart)).toBe(0);
    },
  );
});
