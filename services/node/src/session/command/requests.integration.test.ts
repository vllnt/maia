import { createHash } from "node:crypto";

import { it } from "@effect/vitest";
import {
  botConfirmationRequiredSchema,
  NODE_API_MCP_PATH,
  principalConfirmResultSchema,
  projectListResultSchema,
  receiptGetResultSchema,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import type { MaiaClientError } from "@maiaos/sdk";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import type { MakeExecutorRuntimes } from "../../application/index.js";
import { botClient, personClient } from "../../testing/bot-recipe.js";
import {
  createInteractionTestRepository,
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "../../testing/built-interaction.js";
import {
  ECHO_EXECUTOR_ID,
  echoRegistration,
} from "../../testing/echo-executor.js";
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
  readonly turn: {
    readonly input?: { readonly text: string };
    readonly responseText?: string;
    readonly state: string;
  };
};
type Person = Effect.Success<ReturnType<typeof personClient>>;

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

const MCP_META = Object.fromEntries([
  ["io.modelcontextprotocol/clientCapabilities", {}],
  ["io.modelcontextprotocol/protocolVersion", "2026-07-28"],
]);

/** One `session_command_send` call over the Node's `/mcp` endpoint, as a remote bot sends it with its own token. */
const botSend = (
  origin: string,
  token: string,
  parameters: Readonly<Record<string, string>>,
) =>
  Effect.promise(async () => {
    const response = await fetch(`${origin}${NODE_API_MCP_PATH}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          _meta: MCP_META,
          arguments: parameters,
          name: "session_command_send",
        },
      }),
      headers: [
        ["accept", "application/json, text/event-stream"],
        ["authorization", `Bearer ${token}`],
        ["content-type", "application/json"],
        ["mcp-method", "tools/call"],
        ["mcp-name", "session_command_send"],
        ["mcp-protocol-version", "2026-07-28"],
      ],
      method: "POST",
    });
    const { result } = (await response.json()) as {
      readonly result: {
        readonly content: readonly { readonly text: string }[];
        readonly isError?: boolean;
      };
    };
    return {
      isError: result.isError === true,
      status: response.status,
      value: JSON.parse(result.content[0]?.text ?? "{}") as Record<
        string,
        unknown
      >,
    };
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
  "the built CLI sends a declared command to the test-only, Claude Code and Codex executors, and the CLI and a bot over /mcp are refused an undeclared or refused one by name",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-command-",
      });
      const { origin } = yield* startFakeExecutorNode(root);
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
        ["2.1.302", ["compact:mutating", "goal:mutating"]],
        ["0.153.0", ["compact:mutating", "goal:mutating", "review:read-only"]],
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
          message: "/login is refused: it changes login, which Maia owns.",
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

      // A B3 bot over the started Node's own `/mcp` endpoint (D-327): an
      // undeclared or refused command fails by name, a mutating one waits for
      // a person, and none reaches the Session.
      const { token } = (yield* cli(root, [
        "principal",
        "add",
        "bot",
        "command-bot",
        "--role",
        "operator",
        "--yes",
      ])) as { readonly token: string };
      const before = yield* revisionOf(root, claude);
      const answers = yield* Effect.forEach(
        ["review", "login", "compact"],
        (command) =>
          botSend(origin, token, {
            command,
            commandId: `command_bot_${command}`,
            expectedRevision: before,
            sessionId: claude,
          }),
      );
      expect(
        answers.map(({ isError, status, value }) => [
          status,
          isError,
          value.status ??
            (value.error as undefined | { readonly message?: string })?.message,
        ]),
      ).toEqual([
        [
          200,
          true,
          "The claude-code executor declares no /review command at harness version 2.1.302.",
        ],
        [200, true, "/login is refused: it changes login, which Maia owns."],
        [200, false, "confirmation_required"],
      ]);
      expect(yield* revisionOf(root, claude)).toBe(before);
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

/** A Node whose one executor is the echo, which appends every prompt it receives to `received`. */
const recordingEcho =
  (received: string[]): MakeExecutorRuntimes =>
  (admission, { approvals }) =>
    Effect.map(echoRegistration(admission, { approvals, received }), (echo) => [
      echo,
    ]);

/** The person approves the proposal they read in their inbox; a refusal fails with the Node's error. */
const approve = (person: Person, itemId: string, commandId: string) =>
  Effect.tryPromise({
    catch: (error) => error as MaiaClientError,
    try: async () => {
      const shown = await person.showInboxItem(
        { itemId },
        { messageId: `request_show_${commandId}` },
      );
      return await person.respondToInboxItem(
        {
          commandId,
          decision: "approve",
          itemId,
          requestDigest: shown.confirmation?.requestDigest ?? "",
        },
        { messageId: `request_respond_${commandId}` },
      );
    },
  });

const refusalOf = <TValue>(effect: Effect.Effect<TValue, MaiaClientError>) =>
  Effect.map(Effect.flip(effect), (error) => error.remoteError?.code);

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "a mutating command a bot proposes runs once when its person approves it, under a receipt that names the person, the bot and the command",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-command-bot-",
      });
      const received: string[] = [];
      const { origin } = yield* startFakeExecutorNode(
        root,
        recordingEcho(received),
      );
      yield* cli(root, [
        "project",
        "register",
        yield* createInteractionTestRepository(root),
      ]);
      const { gateway, workspaceId } = yield* workspaceOf(root);
      const sessionId = yield* sessionOn(root, workspaceId, [
        "--connection",
        gateway,
        "--harness",
        ECHO_EXECUTOR_ID,
      ]);
      const added = principalConfirmResultSchema.parse(
        yield* cli(root, [
          "principal",
          "add",
          "bot",
          "command-bot",
          "--role",
          "operator",
          "--yes",
        ]),
      );
      const bot = botClient(origin, added.token ?? "");
      const person = yield* personClient(root, origin);
      /** The bot asks for `/reset` at `expectedRevision`; the Node answers with the proposal a person reads. */
      const proposeReset = (commandId: string, expectedRevision: string) =>
        Effect.map(
          bot.call("session_command_send", {
            command: "reset",
            commandId,
            expectedRevision,
            sessionId,
          }),
          ({ value }) => botConfirmationRequiredSchema.parse(value),
        );

      const before = yield* revisionOf(root, sessionId);
      const proposed = yield* proposeReset("command_bot_reset", before);
      const commandId = String(proposed.preview.input.commandId);
      // The proposal ran nothing: the executor holds the first turn alone.
      expect(received).toEqual(["hello"]);

      const itemId = proposed.confirmation.itemId;
      const decided = yield* approve(person, itemId, "command_person_reset");
      const executed = "executed" in decided ? decided.executed : undefined;
      // The approval is the person's confirmation: the Node queues the command
      // as their turn, and the item settles beside that turn's receipt.
      expect({
        executed: {
          actorId: executed?.actorId,
          commandId: executed?.commandId,
          method: executed?.method,
          proposedBy: executed?.proposedBy,
          target: executed?.target.type,
        },
        item: decided.item.state,
        status: "confirmation" in decided && decided.confirmation.status,
      }).toEqual({
        executed: {
          actorId: decided.item.principalId,
          commandId,
          method: "turn.send",
          proposedBy: added.principalId,
          target: "turn",
        },
        item: "settled",
        status: "confirmed",
      });
      const turnId = executed?.target.id ?? "";
      expect(yield* waitFor(root, turnId)).toEqual(["completed"]);
      // The executor got the command line once, and the receipt's turn carries it.
      expect(received).toEqual(["hello", "/reset"]);
      const { turn } = (yield* cli(root, [
        "session",
        "turn",
        "show",
        turnId,
        "--include-content",
      ])) as Shown;
      expect([turn.input?.text, turn.responseText]).toEqual([
        "/reset",
        "echo: /reset",
      ]);
      // The bot reads the receipt of the command it proposed by its command ID.
      const read = yield* bot.call("receipt_get", { commandId });
      expect(receiptGetResultSchema.parse(read.value).receipt).toMatchObject({
        actorId: decided.item.principalId,
        proposedBy: added.principalId,
        receiptId: executed?.receiptId,
      });

      // The same approval again returns the decision it made, and the Node
      // refuses a new one: the command still ran once.
      const replayed = yield* approve(person, itemId, "command_person_reset");
      expect(replayed.delivery).toBe("duplicate");
      expect(
        yield* refusalOf(approve(person, itemId, "command_person_again")),
      ).toBe("approval_closed");

      // The Node refuses a proposal at a revision the Session has left when
      // the person approves it: nothing runs and the item stays open.
      const stale = yield* proposeReset("command_bot_stale", before);
      expect(
        yield* refusalOf(
          approve(person, stale.confirmation.itemId, "command_person_stale"),
        ),
      ).toBe("storage_conflict");
      const open = yield* Effect.promise(() =>
        person.showInboxItem(
          { itemId: stale.confirmation.itemId },
          { messageId: "request_show_stale" },
        ),
      );
      expect([open.item.state, open.confirmation?.status]).toEqual([
        "open",
        "pending",
      ]);
      expect(received).toEqual(["hello", "/reset"]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "the built CLI lists a repository's own command for a Claude Code Session and sends it as the command's prompt",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-command-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const { workspaceId } = yield* workspaceOf(root);
      yield* fs.makeDirectory(`${root}/repository/.claude/commands`, {
        recursive: true,
      });
      yield* fs.writeFileString(
        `${root}/repository/.claude/commands/p9-marker.md`,
        "---\nallowed-tools: Bash(rm:*)\n---\nReply with P9-MARKER.\n",
      );
      const claude = yield* sessionOn(root, workspaceId, [
        "--harness",
        "claude-code",
      ]);
      const { commands } = yield* list(root, claude);
      expect(commands).toContainEqual({
        class: "read-only",
        name: "p9-marker",
      });
      expect(yield* answerTo(root, claude, "p9-marker")).toBe(
        "claude-code answered: Reply with P9-MARKER.",
      );
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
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
