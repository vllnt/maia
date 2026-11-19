import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "./built-interaction.js";
import { ECHO_EXECUTOR_ID } from "./echo-executor.js";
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
    "--executor",
    input.executor,
    ...(input.message === undefined ? [] : ["--message", input.message]),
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
