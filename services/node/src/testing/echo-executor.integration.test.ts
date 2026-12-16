import { createHash } from "node:crypto";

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
  runInteractionTestCli,
} from "./built-interaction.js";
import {
  ECHO_EXECUTOR_ID,
  FAKE_EXECUTOR_HOLD_MARKER,
  QUIET_ECHO_EXECUTOR_ID,
} from "./echo-executor.js";
import {
  grantToProject,
  setUpAsPerson,
  startFakeExecutorNode,
} from "./fake-executor-node.js";

const cli = (root: string, argv: readonly string[]) =>
  Effect.map(runInteractionTestCli(root, argv), interactionCliResult);

/** Adds a gateway account, which serves any executor, and offers it to a Project as a person does. */
const addGatewayAsPerson = (root: string, projectId: string, name: string) =>
  Effect.gen(function* () {
    interactionCliResult(
      yield* runInteractionTestCli(
        root,
        [
          "login",
          "gateway",
          "--name",
          name,
          "--base-url",
          "http://127.0.0.1:9",
          "--api-key-stdin",
        ],
        "test-gateway-key-0001",
      ),
    );
    yield* grantToProject(root, projectId, name);
  });

/** The Project, Workspace and gateway account a person set up. */
const gatewayWorkspace = (root: string) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      yield* cli(root, ["project", "list"]),
    ).items;
    if (project === undefined) return yield* Effect.die("No Project.");
    yield* addGatewayAsPerson(root, project.id, "echo-gateway");
    const [workspace] = workspaceListResultSchema.parse(
      yield* cli(root, ["workspace", "list", "--project", project.id]),
    ).items;
    const listed = (yield* cli(root, ["connection", "list"])) as {
      readonly items: readonly {
        readonly connectionId: string;
        readonly name: string;
      }[];
    };
    const gateway = listed.items.find(
      (connection) => connection.name === "echo-gateway",
    );
    if (workspace === undefined || gateway === undefined)
      return yield* Effect.die("No Workspace or gateway.");
    return { connectionId: gateway.connectionId, workspaceId: workspace.id };
  });

const createOnGateway = (
  root: string,
  input: {
    readonly connectionId: string;
    readonly executor: string;
    readonly message?: string;
    readonly workspaceId: string;
  },
) =>
  runInteractionTestCli(root, [
    "session",
    "create",
    "--workspace",
    input.workspaceId,
    "--connection",
    input.connectionId,
    "--harness",
    input.executor,
    ...(input.message === undefined ? [] : ["--text", input.message]),
  ]);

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

type TurnView = {
  readonly turn: {
    readonly attachments?: readonly unknown[];
    readonly id: string;
    readonly sessionId: string;
    readonly sessionRevision: string;
    readonly state: string;
  };
};

type SteerView = {
  readonly delivery: string;
  readonly path: string;
  readonly sourceState: string;
  readonly sourceTurnId: string;
  readonly state: string;
  readonly turnId: string;
};

const showTurn = (root: string, turnId: string, ...flags: string[]) =>
  Effect.map(
    cli(root, ["session", "turn", "show", turnId, ...flags]),
    (shown) => shown as TurnView & { turn: { responseText?: string } },
  );

/** Polls until the turn runs; returns the Session revision a steer compares. */
const untilRunning = (root: string, turnId: string) => {
  const read: Effect.Effect<string, unknown, ChildProcessSpawner> = Effect.gen(
    function* () {
      const { turn } = yield* showTurn(root, turnId);
      if (turn.state === "running") return turn.sessionRevision;
      yield* Effect.sleep("50 millis");
      return yield* read;
    },
  );
  return read.pipe(Effect.timeout("20 seconds"));
};

const steerArgv = (turnId: string, revision: string, commandId: string) => [
  "session",
  "turn",
  "steer",
  turnId,
  "--expected-session-revision",
  revision,
  "--command-id",
  commandId,
  "--prompt-stdin",
];

const CONFIRM_STEER = ["session", "turn", "steer", "--confirm-stdin"];

const echoSession = (root: string, executor: string, message: string) =>
  Effect.gen(function* () {
    const { connectionId, workspaceId } = yield* gatewayWorkspace(root);
    const created = interactionCliResult(
      yield* createOnGateway(root, {
        connectionId,
        executor,
        message,
        workspaceId,
      }),
    ) as { readonly items: readonly { readonly turnId: string }[] };
    return created.items[0]?.turnId ?? "";
  });

const linuxOrArm = () =>
  process.platform !== "linux" &&
  !(process.platform === "darwin" && process.arch === "arm64");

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

type ForkView = {
  readonly delivery: string;
  readonly path: string;
  readonly receiptId: string;
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly turnId?: string;
};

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

const pngBytes = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.from("fixture"),
]);

const sessionRevision = (root: string, sessionId: string) =>
  Effect.map(
    cli(root, ["session", "show", sessionId]),
    (shown) =>
      (shown as { readonly session: { readonly revision: string } }).session
        .revision,
  );

const sendWithFile = (
  input: {
    readonly commandId: string;
    readonly path: string;
    readonly revision: string;
    readonly sessionId: string;
  },
  root: string,
) =>
  runInteractionTestCli(
    root,
    [
      "session",
      "turn",
      "send",
      "--session",
      input.sessionId,
      "--prompt-stdin",
      "--expected-revision",
      input.revision,
      "--attach",
      input.path,
      "--command-id",
      input.commandId,
    ],
    "look at this",
  );

it.live.skipIf(linuxOrArm())(
  "the built CLI sends an image to an executor that takes files and refuses a disallowed or oversize file before it sends anything",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-attach-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const first = yield* echoSession(root, ECHO_EXECUTOR_ID, "ping");
      yield* cli(root, ["session", "turn", "wait", first, "--timeout", "5s"]);
      const { sessionId } = (yield* showTurn(root, first)).turn;
      yield* fs.writeFile(`${root}/shot.png`, pngBytes);
      yield* fs.writeFile(`${root}/notes.txt`, Buffer.from("plain text"));
      yield* fs.writeFile(
        `${root}/big.png`,
        Buffer.concat([pngBytes, Buffer.alloc(600 * 1024)]),
      );

      const revision = yield* sessionRevision(root, sessionId);
      const sent = interactionCliResult(
        yield* sendWithFile(
          {
            commandId: "attach-ok",
            path: `${root}/shot.png`,
            revision,
            sessionId,
          },
          root,
        ),
      ) as { readonly turnId: string };
      const sha256 = createHash("sha256").update(pngBytes).digest("hex");
      yield* cli(root, [
        "session",
        "turn",
        "wait",
        sent.turnId,
        "--timeout",
        "5s",
      ]);
      const { turn } = yield* showTurn(root, sent.turnId, "--include-content");
      expect(turn.attachments).toEqual([
        {
          byteLength: pngBytes.byteLength,
          mediaType: "image/png",
          name: "shot.png",
          sha256,
        },
      ]);
      expect(turn.responseText).toBe(
        `echo: look at this [attached: shot.png image/png ${sha256}]`,
      );

      const settled = yield* sessionRevision(root, sessionId);
      yield* Effect.forEach(
        [
          ["notes.txt", "attach-text"],
          ["big.png", "attach-big"],
        ] as const,
        ([name, commandId]) =>
          Effect.gen(function* () {
            const refused = yield* sendWithFile(
              {
                commandId,
                path: `${root}/${name}`,
                revision: settled,
                sessionId,
              },
              root,
            );
            expect(interactionCliError(refused)).toBe(
              "turn_attachment_refused",
            );
            expect(yield* sessionRevision(root, sessionId)).toBe(settled);
          }),
      );
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

it.live.skipIf(linuxOrArm())(
  "the built CLI refuses a file for an executor that declares no attachments and sends nothing",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-attach-quiet-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const turnId = yield* echoSession(root, QUIET_ECHO_EXECUTOR_ID, "ping");
      yield* cli(root, ["session", "turn", "wait", turnId, "--timeout", "5s"]);
      const { sessionId } = (yield* showTurn(root, turnId)).turn;
      yield* fs.writeFile(`${root}/shot.png`, pngBytes);
      const revision = yield* sessionRevision(root, sessionId);

      const refused = yield* sendWithFile(
        {
          commandId: "attach-quiet",
          path: `${root}/shot.png`,
          revision,
          sessionId,
        },
        root,
      );
      expect(interactionCliError(refused)).toBe("turn_attachment_refused");
      expect(
        (
          JSON.parse(refused.stderr) as {
            readonly error: { readonly message: string };
          }
        ).error.message,
      ).toBe("This Session's executor takes no attachments.");
      expect(yield* sessionRevision(root, sessionId)).toBe(revision);
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

it.live.skipIf(linuxOrArm())(
  "an invalid tool rules file refuses to start a Session, naming the file and key and never the value",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-tool-rules-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      yield* fs.makeDirectory(`${root}/repository/.maia`);
      yield* fs.writeFileString(
        `${root}/repository/.maia/tool-rules.json`,
        JSON.stringify({
          rules: [{ action: "deny", kind: "command", prefix: "SECRET\u0007" }],
          schemaVersion: 1,
        }),
      );
      const { connectionId, workspaceId } = yield* gatewayWorkspace(root);
      const refused = yield* createOnGateway(root, {
        connectionId,
        executor: ECHO_EXECUTOR_ID,
        message: "ping",
        workspaceId,
      });
      expect(refused.code).not.toBe(0);
      expect(`${refused.stdout}${refused.stderr}`).not.toContain("SECRET");
      expect(JSON.parse(refused.stdout)).toMatchObject({
        result: {
          result: {
            items: [
              {
                error: {
                  code: "configuration_invalid",
                  message:
                    "The Project's .maia/tool-rules.json is invalid: check rule 1's 'prefix'; it takes schemaVersion 1 and a 'rules' list of allow, ask or deny rules.",
                  operationId: "session.start",
                },
                stage: "refused",
              },
            ],
          },
        },
      });
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

it.live.skipIf(linuxOrArm())(
  "the built CLI shows a Project's tool rules: none without a file, the file's rules in order, and an invalid file's key without its value",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-tool-rules-show-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const [project] = projectListResultSchema.parse(
        yield* cli(root, ["project", "list"]),
      ).items;
      const projectId = project?.id ?? "";
      const show = ["project", "tool-rules", "show", projectId];
      expect(yield* cli(root, show)).toEqual({
        method: "project.tool-rules.show",
        projectId,
        rules: [],
        source: "none",
      });

      yield* fs.makeDirectory(`${root}/repository/.maia`);
      const rulesFile = `${root}/repository/.maia/tool-rules.json`;
      const rules = [
        { action: "deny", kind: "command", prefix: "pnpm publish" },
        { action: "allow", kind: "file_change", path: "src/**" },
      ];
      yield* fs.writeFileString(
        rulesFile,
        JSON.stringify({ rules, schemaVersion: 1 }),
      );
      expect(yield* cli(root, show)).toEqual({
        method: "project.tool-rules.show",
        projectId,
        rules,
        source: "file",
      });

      yield* fs.writeFileString(
        rulesFile,
        JSON.stringify({
          rules: [{ action: "deny", kind: "command", prefix: "SECRET\u0007" }],
          schemaVersion: 1,
        }),
      );
      const invalid = yield* runInteractionTestCli(root, show);
      expect(invalid.stderr).not.toContain("SECRET");
      expect(JSON.parse(invalid.stderr)).toMatchObject({
        error: {
          code: "configuration_invalid",
          message:
            "The Project's .maia/tool-rules.json is invalid: check rule 1's 'prefix'; it takes schemaVersion 1 and a 'rules' list of allow, ask or deny rules.",
        },
      });
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);
