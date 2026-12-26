import { it } from "@effect/vitest";
import { turnWaitResultSchema } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "../binaries/index.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../executor-node/index.js";

import {
  ECHO_EXECUTOR_ID,
  FAKE_EXECUTOR_HOLD_MARKER,
  QUIET_ECHO_EXECUTOR_ID,
} from "./echo-executor.js";
import {
  cli,
  CONFIRM_STEER,
  createOnGateway,
  echoSession,
  gatewayWorkspace,
  linuxOrArm,
  sessionRevision,
  showTurn,
  steerArgv,
  type SteerView,
  untilRunning,
} from "./testing/echo-cli.js";

type ForkView = {
  readonly delivery: string;
  readonly path: string;
  readonly receiptId: string;
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly turnId?: string;
};

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "the built CLI runs a full turn on the test-only executor and refuses an id no executor registered",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-echo-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const { connectionId, workspaceId } = yield* gatewayWorkspace(root);

      const created = interactionCliResult(
        yield* createOnGateway(root, {
          connectionId,
          executor: ECHO_EXECUTOR_ID,
          message: "ping",
          workspaceId,
        }),
      ) as {
        readonly items: readonly {
          readonly sessionId: string;
          readonly stage: string;
          readonly turnId: string;
        }[];
      };
      const [turn] = created.items;
      expect(turn?.stage).toBe("sent");
      const waited = turnWaitResultSchema.parse(
        yield* cli(root, [
          "session",
          "turn",
          "wait",
          turn?.turnId ?? "",
          "--timeout",
          "5s",
        ]),
      );
      expect(waited.turns.map(({ state }) => state)).toEqual(["completed"]);
      const shown = (yield* cli(root, [
        "session",
        "turn",
        "show",
        turn?.turnId ?? "",
        "--include-content",
      ])) as { readonly turn: { readonly responseText?: string } };
      expect(shown.turn.responseText).toBe("echo: ping");
      const session = (yield* cli(root, [
        "session",
        "show",
        turn?.sessionId ?? "",
      ])) as {
        readonly session: { readonly executor?: { readonly kind: string } };
      };
      expect(session.session.executor?.kind).toBe(ECHO_EXECUTOR_ID);

      const refused = yield* createOnGateway(root, {
        connectionId,
        executor: "test-unregistered",
        workspaceId,
      });
      expect(refused.code).not.toBe(0);
      expect(
        (JSON.parse(refused.stderr) as { readonly error: unknown }).error,
      ).toMatchObject({
        code: "command_not_implemented",
        message:
          "The test-unregistered executor is not registered on this node.",
      });
    }).pipe(Effect.provide(interactionTestPlatform)),
  90_000,
);

it.live.skipIf(linuxOrArm())(
  "the built CLI previews a steer without ending the turn, refuses a changed prompt, and once confirmed ends the source turn for good",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-steer-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const held = yield* echoSession(
        root,
        ECHO_EXECUTOR_ID,
        `${FAKE_EXECUTOR_HOLD_MARKER} draft`,
      );
      const revision = yield* untilRunning(root, held);
      const stillRunning = Effect.gen(function* () {
        const { turn } = yield* showTurn(root, held);
        expect([turn.state, turn.sessionRevision]).toEqual([
          "running",
          revision,
        ]);
      });

      const unconfirmed = yield* runInteractionTestCli(
        root,
        steerArgv(held, revision, "steer-use-postgres"),
        "use postgres",
      );
      expect(unconfirmed.code).toBe(64);
      expect(unconfirmed.stderr).toContain("--prompt-stdin --dry-run");
      const preview = interactionCliResult(
        yield* runInteractionTestCli(
          root,
          [...steerArgv(held, revision, "steer-use-postgres"), "--dry-run"],
          "use postgres",
        ),
      ) as { readonly input: unknown; readonly path: string };
      expect(preview).toMatchObject({
        method: "turn.steer.preview",
        path: "interrupt-restart",
      });
      yield* stillRunning;

      const changed = yield* runInteractionTestCli(root, CONFIRM_STEER, {
        ...preview,
        input: { text: "use mysql", type: "text" },
      });
      expect(interactionCliError(changed)).toBe("storage_conflict");
      yield* stillRunning;

      const steered = interactionCliResult(
        yield* runInteractionTestCli(root, CONFIRM_STEER, preview),
      ) as SteerView;
      expect(steered).toMatchObject({
        delivery: "new",
        path: "interrupt-restart",
        sourceState: "interrupted",
        sourceTurnId: held,
      });
      expect(steered.turnId).not.toBe(held);
      expect((yield* showTurn(root, held)).turn.state).toBe("interrupted");
      const waited = turnWaitResultSchema.parse(
        yield* cli(root, [
          "session",
          "turn",
          "wait",
          steered.turnId,
          "--timeout",
          "5s",
        ]),
      );
      expect(waited.turns.map(({ state }) => state)).toEqual(["completed"]);
      const answer = yield* showTurn(root, steered.turnId, "--include-content");
      expect(answer.turn.responseText).toBe("echo: use postgres");
      expect((yield* showTurn(root, held)).turn.state).toBe("interrupted");

      const retried = interactionCliResult(
        yield* runInteractionTestCli(root, CONFIRM_STEER, preview),
      ) as SteerView;
      expect(retried).toMatchObject({ path: "interrupt-restart" });
      expect(retried.turnId).toBe(steered.turnId);

      const idle = yield* runInteractionTestCli(
        root,
        [...steerArgv(steered.turnId, revision, "steer-idle"), "--yes"],
        "again",
      );
      expect(interactionCliError(idle)).toBe("storage_conflict");
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

it.live.skipIf(linuxOrArm())(
  "the built CLI refuses a steer on an executor with no interrupt, names the executor and the capability, and sends nothing",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-steer-quiet-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const turnId = yield* echoSession(root, QUIET_ECHO_EXECUTOR_ID, "ping");
      yield* cli(root, ["session", "turn", "wait", turnId, "--timeout", "5s"]);
      const before = (yield* showTurn(root, turnId)).turn.sessionRevision;

      const refused = yield* runInteractionTestCli(
        root,
        [...steerArgv(turnId, before, "steer-quiet"), "--yes"],
        "use postgres",
      );
      expect(refused.code).not.toBe(0);
      expect(
        (JSON.parse(refused.stderr) as { readonly error: unknown }).error,
      ).toMatchObject({
        code: "command_not_implemented",
        message: `The ${QUIET_ECHO_EXECUTOR_ID} executor cannot steer: it declares no steer and no interrupt for the interrupt-restart fallback on this node.`,
      });
      expect((yield* showTurn(root, turnId)).turn.sessionRevision).toBe(before);
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

it.live.skipIf(linuxOrArm())(
  "the built CLI forks a Session idle by context handoff, its first message carries the history, and a retry returns the same Session",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-fork-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const sourceTurn = yield* echoSession(root, ECHO_EXECUTOR_ID, "ask one");
      yield* cli(root, [
        "session",
        "turn",
        "wait",
        sourceTurn,
        "--timeout",
        "5s",
      ]);
      const sourceId = (yield* showTurn(root, sourceTurn)).turn.sessionId;

      const argv = [
        "session",
        "fork",
        sourceId,
        "--command-id",
        "fork-one",
        "--yes",
      ];
      const forked = (yield* cli(root, argv)) as ForkView;
      expect(forked).toMatchObject({
        delivery: "new",
        path: "context-handoff",
        sourceSessionId: sourceId,
      });
      expect(forked.sessionId).not.toBe(sourceId);
      expect(forked.turnId).toBeUndefined();
      const shown = (yield* cli(root, [
        "session",
        "show",
        forked.sessionId,
      ])) as {
        readonly session: { readonly labels?: Record<string, string> };
      };
      expect(shown.session.labels).toMatchObject({
        ["fork-of"]: sourceId,
        ["fork-path"]: "context-handoff",
        ["fork-turn"]: sourceTurn,
      });

      const retried = (yield* cli(root, argv)) as ForkView;
      expect(retried).toMatchObject({
        delivery: "duplicate",
        path: "context-handoff",
        receiptId: forked.receiptId,
        sessionId: forked.sessionId,
      });
      expect(retried.turnId).toBeUndefined();
      const first = interactionCliResult(
        yield* runInteractionTestCli(
          root,
          [
            "session",
            "turn",
            "send",
            "--session",
            forked.sessionId,
            "--prompt-stdin",
            "--expected-revision",
            yield* sessionRevision(root, forked.sessionId),
            "--command-id",
            "fork-first",
          ],
          "what next",
        ),
      ) as { readonly turnId: string };
      yield* cli(root, [
        "session",
        "turn",
        "wait",
        first.turnId,
        "--timeout",
        "5s",
      ]);
      const answer = yield* showTurn(root, first.turnId, "--include-content");
      expect(answer.turn.responseText).toContain(
        `Context handoff from Session ${sourceId}`,
      );
      expect(answer.turn.responseText).toContain("echo: ask one");
      expect(answer.turn.responseText).toMatch(/User:\nwhat next$/);
      const listed = (yield* cli(root, ["session", "list", "--all"])) as {
        readonly items: readonly unknown[];
      };
      expect(listed.items).toHaveLength(2);
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);
