import { it } from "@effect/vitest";
import {
  botConfirmationRequiredSchema,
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
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "../../testing/built-interaction.js";
import {
  grantToProject,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";
import {
  ECHO_EXECUTOR_ID,
  echoRegistration,
} from "../../testing/test-echo/index.js";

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
