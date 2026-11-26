import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "../../testing/built-interaction.js";
import { ECHO_EXECUTOR_ID } from "../../testing/echo-executor.js";
import {
  grantToProject,
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";

type Created = {
  readonly items: readonly {
    readonly sessionId: string;
    readonly turnId: string;
  }[];
};
type Listed = {
  readonly commands: readonly {
    readonly class: string;
    readonly name: string;
  }[];
  readonly harnessVersion?: string;
};
type Shown = {
  readonly turn: { readonly responseText?: string; readonly state: string };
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

const revisionOf = (root: string, sessionId: string) =>
  Effect.map(
    cli(root, ["session", "show", sessionId]),
    (shown) =>
      (shown as { readonly session: { readonly revision: string } }).session
        .revision,
  );

const list = (root: string, sessionId: string) =>
  Effect.map(
    cli(root, ["session", "command", "list", "--session", sessionId]),
    (listed) => listed as Listed,
  );

/** Sends a command with `--yes`: a preview, then the confirmation it returned. */
const send = (root: string, sessionId: string, command: string) =>
  Effect.gen(function* () {
    const revision = yield* revisionOf(root, sessionId);
    return yield* runInteractionTestCli(root, [
      "session",
      "command",
      "send",
      sessionId,
      command,
      "--expected-revision",
      revision,
      "--command-id",
      `command_${command}_${sessionId}`,
      "--yes",
    ]);
  });

/** Sends a declared command and returns what the executor answered to the turn that carried it. */
const answerTo = (root: string, sessionId: string, command: string) =>
  Effect.gen(function* () {
    const { turn } = interactionCliResult(
      yield* send(root, sessionId, command),
    ) as { readonly turn: { readonly id: string } };
    expect(yield* waitFor(root, turn.id)).toEqual(["completed"]);
    const shown = (yield* cli(root, [
      "session",
      "turn",
      "show",
      turn.id,
      "--include-content",
    ])) as Shown;
    return shown.turn.responseText;
  });

const errorOf = (output: { readonly stderr: string }) =>
  (
    JSON.parse(output.stderr) as {
      readonly error: { readonly code: string; readonly message: string };
    }
  ).error;

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "the built CLI sends a declared command to the test-only, Claude Code and Codex executors, and refuses an undeclared or refused one by name",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-command-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const { gateway, workspaceId } = yield* workspaceOf(root);
      const echo = yield* sessionOn(root, workspaceId, [
        "--connection",
        gateway,
        "--harness",
        ECHO_EXECUTOR_ID,
      ]);
      const claude = yield* sessionOn(root, workspaceId, [
        "--harness",
        "claude-code",
      ]);
      const codex = yield* sessionOn(root, workspaceId, [
        "--harness",
        "codex-cli",
      ]);

      const listed = yield* Effect.forEach([echo, claude, codex], (session) =>
        list(root, session),
      );
      expect(
        listed.map(({ commands, harnessVersion }) => [
          harnessVersion,
          commands
            .filter((command) => command.class !== "refused")
            .map(({ class: kind, name }) => `${name}:${kind}`),
        ]),
      ).toEqual([
        ["0.0.0-echo", ["echo:read-only", "reset:mutating"]],
        ["2.1.302", ["compact:mutating"]],
        ["0.153.0", ["review:read-only"]],
      ]);

      expect([
        yield* answerTo(root, echo, "reset"),
        yield* answerTo(root, claude, "compact"),
        yield* answerTo(root, codex, "review"),
      ]).toEqual([
        "echo: /reset",
        "claude-code answered: /compact",
        "codex-cli answered: /review",
      ]);

      const undeclared = yield* send(root, claude, "review");
      const refused = yield* send(root, echo, "login");
      expect([undeclared.code, refused.code]).toEqual([77, 77]);
      expect([errorOf(undeclared), errorOf(refused)]).toMatchObject([
        {
          code: "session_command_refused",
          message:
            "The claude-code executor declares no /review command at harness version 2.1.302.",
        },
        {
          code: "session_command_refused",
          message:
            "/login is refused: it changes login, which Maia owns; use connection.login.start.",
        },
      ]);

      const asTurn = yield* runInteractionTestCli(
        root,
        [
          "session",
          "turn",
          "send",
          "--session",
          claude,
          "--prompt-stdin",
          "--expected-revision",
          yield* revisionOf(root, claude),
        ],
        "/compact",
      );
      expect(interactionCliError(asTurn)).toBe("session_command_refused");
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);
