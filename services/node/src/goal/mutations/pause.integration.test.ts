import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCliWith,
} from "../../testing/built-interaction.js";
import {
  FAKE_EXECUTOR_HOLD_MARKER,
  fakeExecutorRuntimes,
  type FakeLaunchCredentials,
} from "../../testing/executors/index.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";

// D-364, D-376: the built `maia` against a started Node. A person pauses a
// goal with `maia session pause` (preview, then the piped preview confirmed);
// the parent agent, running the same built CLI under its Session credential,
// gets `session_paused` for every turn it sends, past the goal's turn budget;
// the person's `maia goal transition` lifts the pause.

type Environment = Readonly<Record<string, string>>;

/** One built-CLI call: as the person at the terminal, or as the Session whose launch environment `as` is. */
const maia = (
  root: string,
  argv: readonly string[],
  call: { readonly as?: Environment; readonly input?: unknown } = {},
) =>
  runInteractionTestCliWith(root, {
    argv,
    ...(call.as === undefined ? {} : { environment: call.as }),
    ...(call.input === undefined ? {} : { input: call.input }),
  });

const cli = (
  root: string,
  argv: readonly string[],
  call?: { readonly as?: Environment; readonly input?: unknown },
) =>
  Effect.map(maia(root, argv, call), (output) => {
    expect(output.code, `${output.stdout}${output.stderr}`).toBe(0);
    return interactionCliResult(output);
  });

const sessionIdOf = (created: unknown): string =>
  (created as { readonly items: readonly { readonly sessionId: string }[] })
    .items[0]?.sessionId ?? "";

/** The goal row in the Node's own SQLite file, read the way a second connection would. */
const goalRow = (root: string, sessionId: string) => {
  const { runtimeDirectory } = resolveCurrentLocalNodeProfileLocation({
    profile: interactionTestProfile,
    runtimeRootOverride: root,
  });
  const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"));
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    const row = database
      .prepare(
        `SELECT state, paused_by IS NOT NULL AS marked, budget_used AS used
         FROM session_goals WHERE session_id = ?`,
      )
      .get(sessionId);
    return {
      marked: Number(row?.marked) === 1,
      state: String(row?.state),
      used: Number(row?.used),
    };
  } finally {
    database.close();
  }
};

/** Polls `read` until it has a value: a Session's launch reaches the test after its worker starts. */
const until = <TValue>(
  read: Effect.Effect<TValue | undefined, unknown>,
): Effect.Effect<TValue, unknown> => {
  const loop: Effect.Effect<TValue, unknown> = Effect.flatMap(read, (value) =>
    value === undefined
      ? Effect.andThen(Effect.sleep("50 millis"), loop)
      : Effect.succeed(value),
  );
  return loop.pipe(Effect.timeout("20 seconds"));
};

/**
 * A Node as a person sets it up, an orchestrator the person started and the
 * child that orchestrator created with its own credential, under a goal of
 * two turns.
 */
const startFamily = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "maia-goal-pause-",
  });
  const credentials: FakeLaunchCredentials = new Map();
  yield* startFakeExecutorNode(root, fakeExecutorRuntimes(credentials));
  yield* setUpAsPerson(root, 4);
  const [project] = projectListResultSchema.parse(
    yield* cli(root, ["project", "list"]),
  ).items;
  // A person lets an orchestrator have children: the guard's preview, then the piped preview confirmed.
  const guard = yield* cli(root, [
    "project",
    "guard",
    "set",
    project?.id ?? "",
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
  yield* cli(root, ["project", "guard", "set", "--confirm-stdin"], {
    input: guard,
  });
  const [workspace] = workspaceListResultSchema.parse(
    yield* cli(root, ["workspace", "list", "--project", project?.id ?? ""]),
  ).items;
  const create = (harness: string, commandId: string) => [
    "session",
    "create",
    "--workspace",
    workspace?.id ?? "",
    "--harness",
    harness,
    "--command-id",
    commandId,
  ];
  const parent = sessionIdOf(
    yield* cli(root, [
      ...create("codex-cli", "pause-parent"),
      "--role",
      "orchestrator",
      "--label",
      "owner=lead",
      "--text",
      `Lead the slice. ${FAKE_EXECUTOR_HOLD_MARKER}`,
    ]),
  );
  const agent = yield* until(Effect.sync(() => credentials.get(parent)));
  const child = sessionIdOf(
    yield* cli(
      root,
      [...create("codex-cli", "pause-child"), "--text", "Build the slice."],
      { as: agent },
    ),
  );
  yield* fs.writeFileString(join(root, "goal.md"), "Ship the slice.\n");
  yield* cli(root, [
    "goal",
    "set",
    child,
    "--file",
    "goal.md",
    "--dod",
    "Tests pass.",
    "--budget-turns",
    "2",
  ]);
  return { agent, child, root };
});

it.live.skipIf(process.platform !== "linux")(
  "the built CLI's session pause holds a goal against the parent agent's turns, past its budget, until the person resumes",
  () =>
    Effect.gen(function* () {
      const { agent, child, root } = yield* startFamily;
      const sendAsAgent = (commandId: string) =>
        Effect.gen(function* () {
          const shown = (yield* cli(root, ["session", "show", child])) as {
            readonly session: { readonly revision: string };
          };
          return yield* maia(
            root,
            [
              "session",
              "turn",
              "send",
              "--session",
              child,
              "--prompt-stdin",
              "--expected-revision",
              shown.session.revision,
              "--command-id",
              commandId,
            ],
            { as: agent, input: "Continue." },
          );
        });

      // The agent is not a person: the pause is not its to preview.
      const pause = ["session", "pause", child, "--expected-revision", "1"];
      expect(
        interactionCliError(
          yield* maia(root, [...pause, "--dry-run"], { as: agent }),
        ),
      ).toBe("role_denied");

      // The person previews the pause, then confirms the piped preview.
      const preview = yield* cli(root, [...pause, "--dry-run"]);
      yield* cli(root, ["session", "pause", "--confirm-stdin"], {
        input: preview,
      });
      const paused = { marked: true, state: "paused", used: 0 };
      expect(goalRow(root, child)).toEqual(paused);

      // The Node refuses the parent agent's turns, past the budget of 2.
      const refused = yield* Effect.forEach([1, 2, 3], (attempt) =>
        Effect.map(
          sendAsAgent(`pause-agent-turn-${String(attempt)}`),
          interactionCliError,
        ),
      );
      expect(refused).toEqual([
        "session_paused",
        "session_paused",
        "session_paused",
      ]);
      expect(goalRow(root, child)).toEqual(paused);

      // The agent does not resume the goal; the person does.
      const resume = [
        "goal",
        "transition",
        child,
        "active",
        "--expected-revision",
        "2",
      ];
      expect(
        interactionCliError(yield* maia(root, resume, { as: agent })),
      ).toBe("session_paused");
      yield* cli(root, resume);
      interactionCliResult(yield* sendAsAgent("pause-agent-turn-after"));
      expect(goalRow(root, child)).toEqual({
        marked: false,
        state: "active",
        used: 1,
      });
    }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
  120_000,
);
