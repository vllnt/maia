import { createHash } from "node:crypto";

import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  receiptGetResultSchema,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "../../testing/built-interaction.js";
import {
  grantToProject,
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";
import { ECHO_EXECUTOR_ID } from "../../testing/test-echo/index.js";

type Created = {
  readonly items: readonly {
    readonly sessionId: string;
    readonly turnId: string;
  }[];
};

type Shown = {
  readonly turn: {
    readonly input?: { readonly text: string };
    readonly responseText?: string;
    readonly state: string;
  };
};

const cli = (root: string, argv: readonly string[], input?: unknown) =>
  Effect.map(runInteractionTestCli(root, argv, input), interactionCliResult);

/** The Project's Workspace, and a gateway account offered to it, which serves the test executor. */
const workspaceOf = (root: string) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      yield* cli(root, ["project", "list"]),
    ).items;
    const projectId = project?.id ?? "";
    yield* cli(
      root,
      [
        "login",
        "gateway",
        "--name",
        "echo-gateway",
        "--base-url",
        "http://127.0.0.1:9",
        "--api-key-stdin",
      ],
      "test-gateway-key-0001",
    );
    yield* grantToProject(root, projectId, "echo-gateway");
    const [workspace] = workspaceListResultSchema.parse(
      yield* cli(root, ["workspace", "list", "--project", projectId]),
    ).items;
    const { items } = (yield* cli(root, ["connection", "list"])) as {
      readonly items: readonly {
        readonly connectionId: string;
        readonly name: string;
      }[];
    };
    return {
      gateway:
        items.find(({ name }) => name === "echo-gateway")?.connectionId ?? "",
      workspaceId: workspace?.id ?? "",
    };
  });

/** A Session on `executor` whose first turn completed, so it reported its harness version. */
const sessionOn = (
  root: string,
  workspaceId: string,
  executor: readonly string[],
) =>
  Effect.gen(function* () {
    const [first] = (
      (yield* cli(root, [
        "session",
        "create",
        "--workspace",
        workspaceId,
        ...executor,
        "--text",
        "hello",
      ])) as Created
    ).items;
    yield* waitFor(root, first?.turnId ?? "");
    return first?.sessionId ?? "";
  });

const waitFor = (root: string, turnId: string) =>
  Effect.map(
    cli(root, ["session", "turn", "wait", turnId, "--timeout", "10s"]),
    (waited) =>
      turnWaitResultSchema.parse(waited).turns.map(({ state }) => state),
  );

/** The command ID of the `at`-th line of the harness goal mirror a goal change under `commandId` queues. */
const mirrorId = (at: number, commandId: string) =>
  `goal_mirror_${String(at)}_${createHash("sha256").update(commandId).digest("hex")}`;

/** The input of the turn queued under `commandId`, once it completed; none when the Node queued no such turn. */
const mirroredInput = (root: string, commandId: string) =>
  Effect.gen(function* () {
    const shown = yield* runInteractionTestCli(root, [
      "receipt",
      "show",
      commandId,
    ]);
    if (shown.code !== 0) return;
    const { receipt } = receiptGetResultSchema.parse(
      interactionCliResult(shown),
    );
    expect(yield* waitFor(root, receipt.target.id)).toEqual(["completed"]);
    const { turn } = (yield* cli(root, [
      "session",
      "turn",
      "show",
      receipt.target.id,
      "--include-content",
    ])) as Shown;
    return [turn.input?.text, turn.responseText];
  });

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "a person's goal set and update through the built CLI replace a Codex Session's own goal with /goal clear then /goal <text>, and send nothing to an executor without /goal",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-goal-mirror-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const { gateway, workspaceId } = yield* workspaceOf(root);
      const codex = yield* sessionOn(root, workspaceId, [
        "--harness",
        "codex-cli",
      ]);
      const echo = yield* sessionOn(root, workspaceId, [
        "--connection",
        gateway,
        "--harness",
        ECHO_EXECUTOR_ID,
      ]);
      /** A person's `maia goal set` or `update` with `text`, written to a file the CLI reads. */
      const goal = (
        session: string,
        verb: "set" | "update",
        change: { readonly commandId: string; readonly text: string },
      ) =>
        Effect.gen(function* () {
          const file = `${root}/${change.commandId}.txt`;
          yield* fs.writeFileString(file, change.text);
          const output = yield* runInteractionTestCli(root, [
            "goal",
            verb,
            session,
            "--file",
            file,
            "--command-id",
            change.commandId,
            ...(verb === "update" ? ["--expected-revision", "1"] : []),
          ]);
          expect(output.code, output.stderr).toBe(0);
        });

      yield* goal(codex, "set", {
        commandId: "goal_set_codex",
        text: "Ship the chips.",
      });
      yield* goal(codex, "update", {
        commandId: "goal_update_codex",
        text: "Ship the chip row.",
      });
      yield* goal(echo, "set", {
        commandId: "goal_set_echo",
        text: "Ship the chips.",
      });

      expect(
        yield* Effect.forEach(
          [
            mirrorId(0, "goal_set_codex"),
            mirrorId(1, "goal_set_codex"),
            mirrorId(0, "goal_update_codex"),
            mirrorId(1, "goal_update_codex"),
            mirrorId(0, "goal_set_echo"),
          ],
          (commandId) => mirroredInput(root, commandId),
        ),
      ).toEqual([
        ["/goal clear", "codex-cli answered: /goal clear"],
        ["/goal Ship the chips.", "codex-cli answered: /goal Ship the chips."],
        ["/goal clear", "codex-cli answered: /goal clear"],
        [
          "/goal Ship the chip row.",
          "codex-cli answered: /goal Ship the chip row.",
        ],
        undefined,
      ]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);
