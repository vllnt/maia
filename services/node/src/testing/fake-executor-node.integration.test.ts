import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  sessionListResultSchema,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Clock, Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "./built-interaction.js";
import { setUpAsPerson, startFakeExecutorNode } from "./fake-executor-node.js";
import {
  FAKE_EXECUTOR_SLOW_MARKER,
  fakeExecutorAnswer,
} from "./fake-executors.js";

type TaskItem = {
  readonly line: number;
  readonly sessionId?: string;
  readonly stage: string;
  readonly turnId?: string;
};

const cli = (root: string, argv: readonly string[]) =>
  Effect.map(runInteractionTestCli(root, argv), (output) => {
    expect(output.stderr, argv.join(" ")).toBe("");
    return interactionCliResult(output);
  });

const tasksOf = (result: unknown): readonly TaskItem[] =>
  (result as { readonly items: readonly TaskItem[] }).items;

const projectAndWorkspace = (root: string) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      yield* cli(root, ["project", "list"]),
    ).items;
    if (project === undefined) return yield* Effect.die("No Project.");
    const [workspace] = workspaceListResultSchema.parse(
      yield* cli(root, ["workspace", "list", "--project", project.id]),
    ).items;
    if (workspace === undefined) return yield* Effect.die("No Workspace.");
    return { projectId: project.id, workspaceId: workspace.id };
  });

/** The built CLI's task batch on a Node whose executors are the fakes. */
const runTaskBatch = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { projectId, workspaceId } = yield* projectAndWorkspace(root);
    yield* fs.writeFileString(
      `${root}/tasks.txt`,
      "Review package one.\n\nReview package two.\n",
    );
    const batch = tasksOf(
      yield* cli(root, [
        "session",
        "create",
        "--from-file",
        `${root}/tasks.txt`,
        "--project",
        projectId,
        "--executor",
        "codex-cli",
      ]),
    );
    const single = tasksOf(
      yield* cli(root, [
        "session",
        "create",
        workspaceId,
        "--executor",
        "claude-code",
        "--message",
        "Summarize the README.",
      ]),
    );
    return { batch, single, workspaceId };
  });

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "the built CLI creates, starts and sends a Session per task and lists the whole Node",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-tasks-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const { batch, single, workspaceId } = yield* runTaskBatch(root);
      expect(batch.map((item) => [item.line, item.stage])).toEqual([
        [1, "sent"],
        [3, "sent"],
      ]);
      expect(single.map((item) => item.stage)).toEqual(["sent"]);
      const turnIds = [...batch, ...single].map((item) => item.turnId ?? "");
      const waited = turnWaitResultSchema.parse(
        yield* cli(root, ["turn", "wait", ...turnIds, "--timeout", "5"]),
      );
      expect(waited.turns.map((turn) => turn.state)).toEqual([
        "completed",
        "completed",
        "completed",
      ]);
      const answers = yield* Effect.forEach(turnIds, (turnId) =>
        Effect.map(
          cli(root, ["turn", "show", turnId, "--include-content"]),
          (result) =>
            (result as { readonly turn: { readonly responseText?: string } })
              .turn.responseText,
        ),
      );
      expect(answers).toEqual([
        fakeExecutorAnswer("codex-cli", "Review package one."),
        fakeExecutorAnswer("codex-cli", "Review package two."),
        fakeExecutorAnswer("claude-code", "Summarize the README."),
      ]);

      const created = (yield* cli(root, [
        "session",
        "create",
        workspaceId,
        "--executor",
        "claude-code",
      ])) as {
        readonly receipt: { readonly aggregateRevision: string };
        readonly sessionId: string;
        readonly state: string;
      };
      expect(created.state).toBe("idle");
      const started = (yield* cli(root, [
        "session",
        "start",
        created.sessionId,
        "--expected-revision",
        created.receipt.aggregateRevision,
        "--wait",
      ])) as { readonly state: string };
      expect(started.state).toBe("running");

      const listed = sessionListResultSchema.parse(
        yield* cli(root, ["session", "list", "--all", "--limit", "10"]),
      );
      expect(listed.items).toHaveLength(4);
      expect(listed.attention).toEqual([]);
      const needing = sessionListResultSchema.parse(
        yield* cli(root, ["session", "list", "--all", "--attention"]),
      );
      expect(needing.items).toEqual([]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  90_000,
);

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "a turn wait that is already polling never holds back the turn it waits on",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-wait-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const { workspaceId } = yield* projectAndWorkspace(root);
      const slow = tasksOf(
        yield* cli(root, [
          "session",
          "create",
          workspaceId,
          "--executor",
          "codex-cli",
          "--message",
          `${FAKE_EXECUTOR_SLOW_MARKER} Review package three.`,
        ]),
      );
      const waitStarted = yield* Clock.currentTimeMillis;
      const slowWait = turnWaitResultSchema.parse(
        yield* cli(root, [
          "turn",
          "wait",
          slow[0]?.turnId ?? "",
          "--timeout",
          "30",
        ]),
      );
      expect(slowWait.turns.map((turn) => turn.state)).toEqual(["completed"]);
      expect((yield* Clock.currentTimeMillis) - waitStarted).toBeLessThan(
        10_000,
      );
    }).pipe(Effect.provide(interactionTestPlatform)),
  60_000,
);
