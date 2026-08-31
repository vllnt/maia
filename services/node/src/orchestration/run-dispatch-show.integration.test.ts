import { Buffer } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectLocalNode } from "@maiaos/sdk/node";
import { afterEach, expect, it } from "vitest";

import {
  builtSessionTestBudgetMs,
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

const graph = {
  dispatchTaskKey: "leaf",
  rootTaskKey: "root",
  tasks: [
    {
      clientKey: "root",
      dependsOn: ["mid"],
      objective: "Coordinate the bounded three-task run",
    },
    {
      clientKey: "mid",
      dependsOn: ["leaf"],
      objective: "Inspect the intermediate objective",
    },
    {
      clientKey: "leaf",
      dependsOn: [],
      objective: "Inspect the selected dispatch objective",
    },
  ],
} as const;

type CompactRunList = {
  readonly command: "run.list";
  readonly result: {
    readonly items: readonly {
      readonly dispatchId?: string;
      readonly dispatchTaskId?: string;
      readonly id: string;
      readonly revision: string;
    }[];
  };
};

type CompactDispatchShow = {
  readonly command: "run.dispatch.show";
  readonly dispatch: {
    readonly attemptId: string;
    readonly id: string;
    readonly revision: string;
    readonly runId: string;
    readonly state: string;
    readonly taskId: string;
    readonly terminalId: string;
  };
};

const parseCompactRunList = (output: string): CompactRunList => {
  const envelope = JSON.parse(output.trim()) as {
    readonly result: CompactRunList;
  };
  return envelope.result;
};

const parseCompactDispatchShow = (output: string): CompactDispatchShow => {
  const envelope = JSON.parse(output.trim()) as {
    readonly result: CompactDispatchShow;
  };
  return envelope.result;
};

const parseCompactCreate = (output: string) => {
  const envelope = JSON.parse(output.trim()) as {
    readonly result: {
      readonly aggregate: {
        readonly dispatch: {
          readonly id: string;
          readonly revision: string;
          readonly taskId: string;
        };
        readonly run: {
          readonly dispatchTaskId: string;
          readonly id: string;
          readonly revision: string;
        };
      };
    };
  };
  return envelope.result;
};

const reconstructedRunShowFat = (value: unknown): string =>
  `${JSON.stringify({ ok: true, result: { command: "run.show", result: value } })}\n`;

const connectClient = async (root: string) => {
  const connection = await connectLocalNode({
    profile: "default",
    runtimeRootOverride: root,
  });
  return connection.client;
};

describeStrongBuiltSession("built local-v1 run.dispatch.show", () => {
  it(
    "shows one Dispatch without the Run aggregate",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 6,
        gitCommands: 5,
        sdkCalls: 3,
        shutdowns: 1,
        startups: 1,
      }),
    },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-run-dispatch-show-"));
      const node = await startBuiltSessionNode({ root });
      const repositoryParent = await mkdtemp(
        join(tmpdir(), "maia-run-dispatch-show-repo-"),
      );
      repositoryParents.add(repositoryParent);
      const repositoryRoot =
        await initializeSessionGitRepository(repositoryParent);
      const client = await connectClient(node.root);
      const registered = await client.registerProject(
        {
          commandId: "command_run_dispatch_show_project",
          expectedRevision: "0",
          name: "Dispatch show",
          rootPath: repositoryRoot,
        },
        { messageId: "request_run_dispatch_show_project" },
      );
      const terminal = await client.createTerminal(
        {
          commandId: "command_run_dispatch_show_terminal",
          expectedRevision: "0",
          workspaceId: registered.workspace.id,
        },
        { messageId: "request_run_dispatch_show_terminal" },
      );
      if (!("accepted" in terminal) || terminal.accepted) {
        throw new Error("Expected the unavailable Terminal create result.");
      }
      const createdOutput = await runBuiltSessionCli(
        node,
        [
          "run",
          "create",
          registered.workspace.id,
          terminal.terminal.id,
          "--graph-stdin",
          "--command-id",
          "command_run_dispatch_show_01",
          "--json",
        ],
        JSON.stringify(graph),
      );
      expect(createdOutput.code, createdOutput.stderr).toBe(0);
      const created = parseCompactCreate(createdOutput.stdout);
      const runId = created.aggregate.run.id;
      const listOutput = await runBuiltSessionCli(node, [
        "run",
        "list",
        "--workspace",
        registered.workspace.id,
        "--json",
      ]);
      expect(listOutput.code, listOutput.stderr).toBe(0);
      const listed = parseCompactRunList(listOutput.stdout);
      const listedRun = listed.result.items.find((item) => item.id === runId);
      expect(listedRun?.dispatchTaskId).toBe(
        created.aggregate.run.dispatchTaskId,
      );
      expect(listedRun).not.toHaveProperty("dispatchId");
      const showStarted = Date.now();
      const showOutput = await runBuiltSessionCli(node, [
        "run",
        "dispatch",
        "show",
        runId,
        "--json",
      ]);
      const showElapsedMs = Date.now() - showStarted;
      expect(showOutput.code, showOutput.stderr).toBe(0);
      expect(showElapsedMs).toBeLessThanOrEqual(150);
      const shown = parseCompactDispatchShow(showOutput.stdout);
      expect(shown.command).toBe("run.dispatch.show");
      expect(Object.keys(shown)).toEqual(["command", "dispatch"]);
      expect(Object.keys(shown.dispatch)).toEqual([
        "attemptId",
        "id",
        "revision",
        "runId",
        "state",
        "taskId",
        "terminalId",
      ]);
      expect(shown.dispatch.id).toBe(created.aggregate.dispatch.id);
      expect(shown.dispatch.revision).toBe(created.aggregate.dispatch.revision);
      expect(shown.dispatch.taskId).toBe(created.aggregate.dispatch.taskId);
      expect(shown.dispatch.runId).toBe(runId);
      expect(showOutput.stdout).not.toMatch(
        /Coordinate the bounded three-task run|Inspect the intermediate objective|Inspect the selected dispatch objective|"result":\{"method"|schemaVersion|createdAt|updatedAt|created_by_terminal_handle|assigneeHandle|preamble/u,
      );
      const missing = await runBuiltSessionCli(node, [
        "run",
        "dispatch",
        "show",
        "run_missing",
        "--json",
      ]);
      expect(missing.code).toBe(66);
      expect(missing.stdout).toBe("");
      const sdkShow = await client.showOrchestrationRun(
        { runId },
        { messageId: "request_run_dispatch_show_fat_baseline" },
      );
      const showBytes = Buffer.byteLength(showOutput.stdout, "utf8");
      const aggregateBytes = Buffer.byteLength(
        reconstructedRunShowFat(sdkShow),
        "utf8",
      );
      expect(showBytes).toBeLessThanOrEqual(Math.floor(aggregateBytes * 0.75));
      const opened = await runBuiltSessionCli(
        node,
        [
          "run",
          "question",
          "open",
          runId,
          shown.dispatch.id,
          "--subject",
          "Recovered Dispatch",
          "--body-stdin",
          "--expected-run-revision",
          listedRun?.revision ?? created.aggregate.run.revision,
          "--expected-dispatch-revision",
          shown.dispatch.revision,
          "--coordinator-epoch",
          "1",
          "--json",
        ],
        "Use the compact Dispatch identity.",
      );
      expect(opened.code, opened.stderr).toBe(0);
      await shutdownBuiltSessionNode(node);
    },
  );
});
