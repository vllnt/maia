import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "../../../testing/built-interaction.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../../testing/fake-executor-node.js";

type Waited = {
  readonly command: string;
  readonly result: {
    readonly satisfied: boolean;
    readonly session: { readonly id: string; readonly state: string };
  };
};

const cli = (root: string, argv: readonly string[]) =>
  runInteractionTestCli(root, argv);

const created = (root: string) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      interactionCliResult(yield* cli(root, ["project", "list"])),
    ).items;
    const [workspace] = workspaceListResultSchema.parse(
      interactionCliResult(
        yield* cli(root, ["workspace", "list", "--project", project?.id ?? ""]),
      ),
    ).items;
    const session = interactionCliResult(
      yield* cli(root, [
        "session",
        "create",
        "--workspace",
        workspace?.id ?? "",
      ]),
    ) as { readonly sessionId: string; readonly state: string };
    return session;
  });

const wait = (root: string, argv: readonly string[]) =>
  cli(root, ["session", "wait", ...argv]);

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "the built CLI waits for a Session state, times out with exit 74 and refuses bad input",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-wait-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const session = yield* created(root);

      // Already in the state: one answer, exit 0.
      const reached = yield* wait(root, [
        session.sessionId,
        "--until",
        session.state,
        "--timeout",
        "5s",
      ]);
      expect(interactionCliResult(reached)).toMatchObject({
        satisfied: true,
        session: { id: session.sessionId, state: session.state },
      });

      // Any one of the named states ends the wait; the output names the state reached.
      const anyOf = yield* wait(root, [
        session.sessionId,
        "--until",
        "failed",
        "--until",
        session.state,
        "--timeout",
        "5s",
      ]);
      expect(interactionCliResult(anyOf)).toMatchObject({
        satisfied: true,
        session: { state: session.state },
      });

      // A state it never reaches inside the timeout: exit 74 with the current Session.
      const other = session.state === "running" ? "stopped" : "running";
      const timedOut = yield* wait(root, [
        session.sessionId,
        "--until",
        other,
        "--timeout",
        "1s",
      ]);
      expect(timedOut.code).toBe(74);
      expect(
        (JSON.parse(timedOut.stdout) as { readonly result: Waited }).result,
      ).toMatchObject({
        command: "session.wait",
        result: {
          satisfied: false,
          session: { id: session.sessionId, state: session.state },
        },
      });

      // A new Session is idle: an activity wait returns at once with it; one it never has times out.
      const idle = yield* wait(root, [
        session.sessionId,
        "--activity",
        "idle",
        "--timeout",
        "5s",
      ]);
      expect(interactionCliResult(idle)).toMatchObject({
        satisfied: true,
        session: { activity: "idle", id: session.sessionId },
      });
      const working = yield* wait(root, [
        session.sessionId,
        "--activity",
        "working,waiting_approval",
        "--timeout",
        "1s",
      ]);
      expect(working.code).toBe(74);
      expect(
        (JSON.parse(working.stdout) as { readonly result: Waited }).result,
      ).toMatchObject({
        command: "session.wait",
        result: {
          satisfied: false,
          session: { activity: "idle", id: session.sessionId },
        },
      });
      const shown = yield* cli(root, ["session", "show", session.sessionId]);
      expect(interactionCliResult(shown)).toMatchObject({
        session: { activity: "idle", id: session.sessionId },
      });
      const neither = yield* wait(root, [session.sessionId]);
      expect(neither.code).toBe(64);

      // An unknown state is a usage error before any wait; an unknown Session is not found.
      const unknownState = yield* wait(root, [
        session.sessionId,
        "--until",
        "sleeping",
      ]);
      expect(unknownState.code).toBe(64);
      expect(interactionCliError(unknownState)).toBe("invalid_argument");
      const missing = yield* wait(root, [
        "session_missing",
        "--until",
        "idle",
        "--timeout",
        "1s",
      ]);
      expect(missing.code).toBe(66);
      expect(interactionCliError(missing)).toBe("resource_not_found");
    }).pipe(Effect.provide(interactionTestPlatform)),
  60_000,
);
