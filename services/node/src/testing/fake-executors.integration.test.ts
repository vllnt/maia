import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { expect } from "vitest";

import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCliWith,
} from "./built-interaction.js";
import { setUpAsPerson, startFakeExecutorNode } from "./fake-executor-node.js";
import {
  FAKE_EXECUTOR_HOLD_MARKER,
  FAKE_EXECUTOR_QUESTION_MARKER,
  fakeExecutorRuntimes,
  type FakeLaunchCredentials,
} from "./fake-executors.js";

type Environment = Readonly<Record<string, string>>;
type Created = {
  readonly items: readonly {
    readonly sessionId: string;
    readonly turnId: string;
  }[];
};
/** One CLI call as a person, or as the Session whose launch variables are `as`. */
type Call = {
  readonly argv: readonly string[];
  readonly as?: Environment;
  readonly input?: unknown;
};

const run = (root: string, call: Call) =>
  runInteractionTestCliWith(root, {
    argv: call.argv,
    ...(call.input === undefined ? {} : { input: call.input }),
    ...(call.as === undefined ? {} : { environment: call.as }),
  });

const cli = (root: string, call: Call) =>
  Effect.map(run(root, call), interactionCliResult);

/** The JSON result of a call that also prints a request in full on stderr, as `approval list` and `answer` do. */
const resultOf = (output: {
  readonly code: number;
  readonly stdout: string;
}) => {
  expect(output.code).toBe(0);
  return (
    JSON.parse(output.stdout) as {
      readonly result: { readonly result: unknown };
    }
  ).result.result;
};

/** A person lets orchestrators nest two deep: preview the Project's guards, then confirm the piped preview. */
const allowDepth = (root: string, projectId: string) =>
  Effect.gen(function* () {
    const preview = yield* cli(root, {
      argv: [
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
      ],
    });
    yield* cli(root, {
      argv: ["project", "guard", "set", "--confirm-stdin"],
      input: preview,
    });
  });

const workspaceOf = (root: string) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      yield* cli(root, { argv: ["project", "list"] }),
    ).items;
    yield* allowDepth(root, project?.id ?? "");
    const [workspace] = workspaceListResultSchema.parse(
      yield* cli(root, {
        argv: ["workspace", "list", "--project", project?.id ?? ""],
      }),
    ).items;
    return workspace?.id ?? "";
  });

/** What a new Session starts with: its first message, extra flags and who creates it. */
type Spawn = {
  readonly as?: Environment;
  readonly extra?: readonly string[];
  readonly message: string;
};

/** Creates, starts and sends one Session's first turn; returns the Session and turn. */
/** A held top-level orchestrator: the Node needs its owner label. */
const orchestrator = (owner: string): Spawn => ({
  extra: ["--role", "orchestrator", "--label", `owner=${owner}`],
  message: FAKE_EXECUTOR_HOLD_MARKER,
});

const spawn = (root: string, workspaceId: string, session: Spawn) =>
  Effect.map(
    cli(root, {
      argv: [
        "session",
        "create",
        "--workspace",
        workspaceId,
        "--executor",
        "codex-cli",
        "--message",
        session.message,
        ...(session.extra ?? []),
      ],
      ...(session.as === undefined ? {} : { as: session.as }),
    }),
    (created) => (created as Created).items[0] ?? { sessionId: "", turnId: "" },
  );

/** Waits for the launch credential the fake executor stored for an orchestrator. */
const launchOf = (credentials: FakeLaunchCredentials, sessionId: string) => {
  const read: Effect.Effect<Environment> = Effect.suspend(() => {
    const found = credentials.get(sessionId);
    return found === undefined
      ? Effect.andThen(Effect.sleep("50 millis"), read)
      : Effect.succeed(found);
  });
  return read.pipe(Effect.timeout("20 seconds"));
};

/** Lists the child's approvals as its orchestrator until its question is open. */
const untilAsked = (root: string, child: string, lead: Environment) => {
  const read: Effect.Effect<string, unknown, ChildProcessSpawner> = Effect.gen(
    function* () {
      const listed = resultOf(
        yield* run(root, {
          argv: ["session", "approval", "list", "--session", child],
          as: lead,
        }),
      ) as { readonly items: readonly { readonly approvalId: string }[] };
      const [first] = listed.items;
      if (first !== undefined) return first.approvalId;
      yield* Effect.sleep("50 millis");
      return yield* read;
    },
  );
  return read.pipe(Effect.timeout("20 seconds"));
};

it.live.skipIf(process.platform !== "linux")(
  "the built CLI lets an orchestrator Session answer its child's question, and no other Session",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-supervisor-",
      });
      const credentials: FakeLaunchCredentials = new Map();
      yield* startFakeExecutorNode(root, fakeExecutorRuntimes(credentials));
      yield* setUpAsPerson(root, 4);
      const workspaceId = yield* workspaceOf(root);
      const lead = yield* spawn(root, workspaceId, orchestrator("lead"));
      const other = yield* spawn(root, workspaceId, orchestrator("other"));
      const leadEnvironment = yield* launchOf(credentials, lead.sessionId);
      const otherEnvironment = yield* launchOf(credentials, other.sessionId);

      const child = yield* spawn(root, workspaceId, {
        as: leadEnvironment,
        message: FAKE_EXECUTOR_QUESTION_MARKER,
      });
      const approvalId = yield* untilAsked(
        root,
        child.sessionId,
        leadEnvironment,
      );

      const refusals = yield* Effect.forEach(
        [
          ["session", "approval", "show", approvalId],
          ["session", "approval", "answer", approvalId, "--text", "Postgres"],
        ],
        (argv) =>
          Effect.map(
            run(root, { argv, as: otherEnvironment }),
            interactionCliError,
          ),
      );
      expect(refusals).toEqual(["role_denied", "role_denied"]);

      const answered = resultOf(
        yield* run(root, {
          argv: [
            "session",
            "approval",
            "answer",
            approvalId,
            "--text",
            "SQLite",
            "--command-id",
            "command_answer",
          ],
          as: leadEnvironment,
        }),
      ) as {
        readonly approval: {
          readonly resolution: { readonly actorId: string };
        };
        readonly receipt: { readonly actorId: string };
      };
      const actorId = `actor_${lead.sessionId}`;
      expect([
        answered.approval.resolution.actorId,
        answered.receipt.actorId,
      ]).toEqual([actorId, actorId]);

      // The same answer through `session answer`, on a second question.
      const second = yield* spawn(root, workspaceId, {
        as: leadEnvironment,
        message: FAKE_EXECUTOR_QUESTION_MARKER,
      });
      const secondApprovalId = yield* untilAsked(
        root,
        second.sessionId,
        leadEnvironment,
      );
      const answerSecond = (
        as: Environment,
        sessionId: string,
        commandId: string,
      ) =>
        run(root, {
          argv: [
            "session",
            "answer",
            sessionId,
            "SQLite",
            "--prompt",
            secondApprovalId,
            "--command-id",
            commandId,
          ],
          as,
        });
      const refusedAnswers = yield* Effect.forEach(
        [
          answerSecond(otherEnvironment, second.sessionId, "command_denied"),
          answerSecond(leadEnvironment, child.sessionId, "command_mismatch"),
        ],
        (output) => Effect.map(output, interactionCliError),
      );
      expect(refusedAnswers).toEqual(["role_denied", "invalid_argument"]);
      const answeredSecond = resultOf(
        yield* answerSecond(
          leadEnvironment,
          second.sessionId,
          "command_answer_second",
        ),
      ) as { readonly receipt: { readonly actorId: string } };
      expect(answeredSecond.receipt.actorId).toBe(actorId);
      const stale = yield* answerSecond(
        leadEnvironment,
        second.sessionId,
        "command_answer_stale",
      );
      // The command prints the prompt first, then the refusal.
      expect(
        interactionCliError({
          ...stale,
          stderr: stale.stderr.trimEnd().split("\n").at(-1) ?? "",
        }),
      ).toBe("approval_closed");

      const waited = turnWaitResultSchema.parse(
        yield* cli(root, {
          argv: ["session", "turn", "wait", child.turnId, "--timeout", "5s"],
        }),
      );
      expect(waited.turns.map((turn) => turn.state)).toEqual(["completed"]);
      const shown = (yield* cli(root, {
        argv: ["session", "turn", "show", child.turnId, "--include-content"],
      })) as { readonly turn: { readonly responseText?: string } };
      expect(shown.turn.responseText).toBe("codex-cli was told: SQLite");
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);
