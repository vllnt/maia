import { it } from "@effect/vitest";
import {
  boardTaskCreateResultSchema,
  boardTaskDelegateConfirmResultSchema,
  projectListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCliWith,
} from "../../testing/built-interaction.js";
import { fakeExecutorRuntimes } from "../../testing/executors/index.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";

// TASK-FLOW-1: the built `maia` against a started Node. A person delegates a
// task with `--yes`, and another from a piped preview; the Node answers each
// with its receipt and the task claimed for the Session it created, and a
// retry of the piped preview, as after a lost answer, replays that receipt.

const cli = (root: string, argv: readonly string[], input?: unknown) =>
  Effect.map(
    runInteractionTestCliWith(root, {
      argv,
      ...(input === undefined ? {} : { input }),
    }),
    (output) => {
      expect(output.code, `${output.stdout}${output.stderr}`).toBe(0);
      return interactionCliResult(output);
    },
  );

const confirmedOf = (value: unknown) =>
  boardTaskDelegateConfirmResultSchema.parse(value);

const delegate = (...argv: readonly string[]) => [
  "board",
  "tasks",
  "delegate",
  ...argv,
];

it.live.skipIf(process.platform !== "linux")(
  "the built CLI delegates a task with --yes and from a piped preview, each claimed for its new Session under a receipt",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-board-delegate-",
      });
      yield* startFakeExecutorNode(root, fakeExecutorRuntimes(new Map()));
      yield* setUpAsPerson(root, 4);
      const [project] = projectListResultSchema.parse(
        yield* cli(root, ["project", "list"]),
      ).items;
      const [workspace] = workspaceListResultSchema.parse(
        yield* cli(root, ["workspace", "list", "--project", project?.id ?? ""]),
      ).items;
      const create = (text: string) =>
        Effect.map(
          cli(root, [
            "board",
            "tasks",
            "create",
            "--workspace",
            workspace?.id ?? "",
            "--path",
            "dev",
            "--text",
            text,
          ]),
          (created) => boardTaskCreateResultSchema.parse(created).task,
        );
      const first = yield* create("Fix the login.");
      const confirmed = confirmedOf(
        yield* cli(root, delegate(first.id, "--harness", "codex-cli", "--yes")),
      );
      expect(confirmed).toMatchObject({
        delivery: "new",
        receipt: { aggregateRevision: "2" },
        task: { claim: { binding: "session" }, id: first.id, state: "claimed" },
      });
      expect(
        yield* cli(root, ["session", "show", confirmed.sessionId]),
      ).toMatchObject({
        session: { id: confirmed.sessionId, labels: { task: first.id } },
      });
      const second = yield* create("Fix the logout.");
      const preview = yield* cli(
        root,
        delegate(second.id, "--harness", "codex-cli", "--dry-run"),
      );
      const piped = confirmedOf(
        yield* cli(root, delegate("--confirm-stdin"), preview),
      );
      expect(piped).toMatchObject({
        delivery: "new",
        task: { id: second.id, state: "claimed" },
      });
      expect(piped.sessionId).not.toBe(confirmed.sessionId);
      expect(
        confirmedOf(yield* cli(root, delegate("--confirm-stdin"), preview)),
      ).toMatchObject({
        delivery: "duplicate",
        receipt: { receiptId: piped.receipt.receiptId },
        sessionId: piped.sessionId,
      });
    }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
  120_000,
);
