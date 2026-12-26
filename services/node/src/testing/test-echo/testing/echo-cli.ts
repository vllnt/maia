import {
  projectListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  interactionCliResult,
  runInteractionTestCli,
} from "../../built-interaction.js";
import { grantToProject } from "../../fake-executor-node.js";

export const cli = (root: string, argv: readonly string[]) =>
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
export const gatewayWorkspace = (root: string) =>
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

export const createOnGateway = (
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

export type TurnView = {
  readonly turn: {
    readonly attachments?: readonly unknown[];
    readonly id: string;
    readonly sessionId: string;
    readonly sessionRevision: string;
    readonly state: string;
  };
};

export type SteerView = {
  readonly delivery: string;
  readonly path: string;
  readonly sourceState: string;
  readonly sourceTurnId: string;
  readonly state: string;
  readonly turnId: string;
};

export const showTurn = (root: string, turnId: string, ...flags: string[]) =>
  Effect.map(
    cli(root, ["session", "turn", "show", turnId, ...flags]),
    (shown) => shown as TurnView & { turn: { responseText?: string } },
  );

/** Polls until the turn runs; returns the Session revision a steer compares. */
export const untilRunning = (root: string, turnId: string) => {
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

export const steerArgv = (
  turnId: string,
  revision: string,
  commandId: string,
) => [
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

export const CONFIRM_STEER = ["session", "turn", "steer", "--confirm-stdin"];

export const echoSession = (root: string, executor: string, message: string) =>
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

export const linuxOrArm = () =>
  process.platform !== "linux" &&
  !(process.platform === "darwin" && process.arch === "arm64");

export const sessionRevision = (root: string, sessionId: string) =>
  Effect.map(
    cli(root, ["session", "show", sessionId]),
    (shown) =>
      (shown as { readonly session: { readonly revision: string } }).session
        .revision,
  );
