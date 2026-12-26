import {
  projectListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { expect } from "vitest";

import {
  interactionCliResult,
  runInteractionTestCliWith,
} from "../../built-interaction.js";
import {
  FAKE_EXECUTOR_HOLD_MARKER,
  type FakeLaunchCredentials,
} from "../fake-executors.js";

export type Environment = Readonly<Record<string, string>>;

export type Created = {
  readonly items: readonly {
    readonly sessionId: string;
    readonly turnId: string;
  }[];
};

/** One CLI call as a person, or as the Session whose launch variables are `as`. */
export type Call = {
  readonly argv: readonly string[];
  readonly as?: Environment;
  readonly input?: unknown;
};

export const run = (root: string, call: Call) =>
  runInteractionTestCliWith(root, {
    argv: call.argv,
    ...(call.input === undefined ? {} : { input: call.input }),
    ...(call.as === undefined ? {} : { environment: call.as }),
  });

export const cli = (root: string, call: Call) =>
  Effect.map(run(root, call), interactionCliResult);

/** The JSON result of a call that also prints a request in full on stderr, as `approval list` and `answer` do. */
export const resultOf = (output: {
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

export const workspaceOf = (root: string) =>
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
export type Spawn = {
  readonly as?: Environment;
  readonly extra?: readonly string[];
  readonly message: string;
};

/** Creates, starts and sends one Session's first turn; returns the Session and turn. */
/** A held top-level orchestrator: the Node needs its owner label. */
export const orchestrator = (owner: string): Spawn => ({
  extra: ["--role", "orchestrator", "--label", `owner=${owner}`],
  message: FAKE_EXECUTOR_HOLD_MARKER,
});

export const spawn = (root: string, workspaceId: string, session: Spawn) =>
  Effect.map(
    cli(root, {
      argv: [
        "session",
        "create",
        "--workspace",
        workspaceId,
        "--harness",
        "codex-cli",
        "--text",
        session.message,
        ...(session.extra ?? []),
      ],
      ...(session.as === undefined ? {} : { as: session.as }),
    }),
    (created) => (created as Created).items[0] ?? { sessionId: "", turnId: "" },
  );

/** Waits for the launch credential the fake executor stored for an orchestrator. */
export const launchOf = (
  credentials: FakeLaunchCredentials,
  sessionId: string,
) => {
  const read: Effect.Effect<Environment> = Effect.suspend(() => {
    const found = credentials.get(sessionId);
    return found === undefined
      ? Effect.andThen(Effect.sleep("50 millis"), read)
      : Effect.succeed(found);
  });
  return read.pipe(Effect.timeout("20 seconds"));
};

/** Lists the child's approvals as its orchestrator until its question is open. */
export const untilAsked = (root: string, child: string, lead: Environment) => {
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
