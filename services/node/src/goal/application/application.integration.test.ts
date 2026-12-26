import { it } from "@effect/vitest";
import {
  goalShowResultSchema,
  projectListResultSchema,
  sessionObserveResultSchema,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { describe, expect } from "vitest";

import {
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCliWith,
} from "../../testing/built-interaction.js";
import {
  FAKE_EXECUTOR_HOLD_MARKER,
  FAKE_EXECUTOR_STEER_MARKER,
  fakeExecutorRuntimes,
  type FakeLaunchCredentials,
} from "../../testing/executors/index.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";

// The built `maia` against a started Node, once per vendor executor. A parent
// agent creates its child with a goal and a definition of done whose line
// names its check; the child's first turn leads with version 1. While that
// turn runs, the parent updates the definition of done, and the running turn
// takes version 2 as a steer. The goal's history lists both versions.

type Environment = Readonly<Record<string, string>>;
type Created = {
  readonly items: readonly {
    readonly sessionId: string;
    readonly turnId: string;
  }[];
};

const cli = (root: string, argv: readonly string[], as?: Environment) =>
  Effect.map(
    runInteractionTestCliWith(root, {
      argv,
      ...(as === undefined ? {} : { environment: as }),
    }),
    (output) => {
      expect(output.code, `${output.stdout}${output.stderr}`).toBe(0);
      return interactionCliResult(output);
    },
  );

/** Polls `read` until it has a value. */
const until = <TValue, TRequirements>(
  read: Effect.Effect<TValue | undefined, unknown, TRequirements>,
): Effect.Effect<TValue, unknown, TRequirements> => {
  const loop: Effect.Effect<TValue, unknown, TRequirements> = Effect.flatMap(
    read,
    (value) =>
      value === undefined
        ? Effect.andThen(Effect.sleep("50 millis"), loop)
        : Effect.succeed(value),
  );
  return loop.pipe(Effect.timeout("20 seconds"));
};

/** A person lets an orchestrator have children: the guard's preview, then the piped preview confirmed. */
const allowChildren = (root: string, projectId: string) =>
  Effect.gen(function* () {
    const preview = yield* cli(root, [
      "project",
      "guard",
      "set",
      projectId,
      "--expected-revision",
      "0",
      "--max-depth",
      "2",
      "--max-live-children",
      "8",
      "--max-messages-per-minute",
      "60",
      "--max-leases-per-session",
      "8",
      "--dry-run",
    ]);
    yield* runInteractionTestCliWith(root, {
      argv: ["project", "guard", "set", "--confirm-stdin"],
      input: preview,
    });
  });

/** A Node as a person sets it up and an orchestrator the person started, with its launch credential. */
const startParent = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "maia-goal-steer-",
  });
  const credentials: FakeLaunchCredentials = new Map();
  yield* startFakeExecutorNode(root, fakeExecutorRuntimes(credentials));
  yield* setUpAsPerson(root, 4);
  const [project] = projectListResultSchema.parse(
    yield* cli(root, ["project", "list"]),
  ).items;
  yield* allowChildren(root, project?.id ?? "");
  const [workspace] = workspaceListResultSchema.parse(
    yield* cli(root, ["workspace", "list", "--project", project?.id ?? ""]),
  ).items;
  const create = (harness: string) => [
    "session",
    "create",
    "--workspace",
    workspace?.id ?? "",
    "--harness",
    harness,
  ];
  const parent = (
    (yield* cli(root, [
      ...create("codex-cli"),
      "--role",
      "orchestrator",
      "--label",
      "owner=lead",
      "--text",
      `Lead the slice. ${FAKE_EXECUTOR_HOLD_MARKER}`,
    ])) as Created
  ).items[0];
  const agent = yield* until(
    Effect.sync(() => credentials.get(parent?.sessionId ?? "")),
  );
  return { actorId: `actor_${parent?.sessionId ?? ""}`, agent, create, root };
});

/** Waits until the child's turn runs in its executor, so a goal change reaches it as a steer. */
const untilRunning = (root: string, sessionId: string, turnId: string) =>
  until(
    Effect.map(cli(root, ["session", "observe", sessionId]), (observed) =>
      sessionObserveResultSchema.parse(observed).items[0]?.runtime?.turn
        ?.turnId === turnId
        ? true
        : undefined,
    ),
  );

const STEER_NOTE =
  "This changed while the turn runs and replaces what the turn started with.";

describe.each(["claude-code", "codex-cli"] as const)("a %s child", (kind) => {
  it.live.skipIf(
    process.platform !== "linux" &&
      !(process.platform === "darwin" && process.arch === "arm64"),
  )(
    "starts on the goal its parent gave it and takes the parent's update as a steer while it runs",
    () =>
      Effect.gen(function* () {
        const { actorId, agent, create, root } = yield* startParent;
        const child = (
          (yield* cli(
            root,
            [
              ...create(kind),
              "--goal",
              "Ship the slice.",
              "--dod",
              "Tests pass.",
              "--check",
              "pnpm test",
              "--text",
              `Build the slice. ${FAKE_EXECUTOR_STEER_MARKER}`,
            ],
            agent,
          )) as Created
        ).items[0] ?? { sessionId: "", turnId: "" };
        yield* untilRunning(root, child.sessionId, child.turnId);

        yield* cli(
          root,
          [
            "goal",
            "update",
            child.sessionId,
            "--expected-revision",
            "1",
            "--dod",
            "Tests pass.",
            "--check",
            "pnpm test",
            "--dod",
            "Docs updated.",
          ],
          agent,
        );

        const waited = turnWaitResultSchema.parse(
          yield* cli(root, [
            "session",
            "turn",
            "wait",
            child.turnId,
            "--timeout",
            "10s",
          ]),
        );
        expect(waited.turns.map((turn) => turn.state)).toEqual(["completed"]);
        const shown = (yield* cli(root, [
          "session",
          "turn",
          "show",
          child.turnId,
          "--include-content",
        ])) as { readonly turn: { readonly responseText?: string } };
        expect(shown.turn.responseText).toBe(
          [
            `${kind} answered: <maia-goal revision="1" version="1">`,
            "Ship the slice.",
            "<maia-dod>",
            "1. [ ] Tests pass. Check: `pnpm test`",
            "</maia-dod>",
            "</maia-goal>",
            "",
            `Build the slice. ${FAKE_EXECUTOR_STEER_MARKER}`,
            `${kind} was steered: <maia-goal revision="2" version="2">`,
            "Ship the slice.",
            "<maia-dod>",
            "1. [ ] Tests pass. Check: `pnpm test`",
            "2. [ ] Docs updated.",
            "</maia-dod>",
            "</maia-goal>",
            "",
            STEER_NOTE,
          ].join("\n"),
        );

        const goal = goalShowResultSchema.parse(
          yield* cli(root, ["goal", "show", child.sessionId, "--history", "4"]),
        );
        expect([goal.goal?.version, goal.revision]).toEqual([2, "2"]);
        expect(
          goal.history?.map(({ dod, setBy, version }) => ({
            dod,
            setBy,
            version,
          })),
        ).toEqual([
          {
            dod: [
              { run: "pnpm test", text: "Tests pass." },
              { text: "Docs updated." },
            ],
            setBy: actorId,
            version: 2,
          },
          {
            dod: [{ run: "pnpm test", text: "Tests pass." }],
            setBy: actorId,
            version: 1,
          },
        ]);
      }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
    120_000,
  );
});
