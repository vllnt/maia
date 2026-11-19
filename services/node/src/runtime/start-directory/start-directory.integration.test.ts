import { realpathSync } from "node:fs";

import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import type { MakeExecutorRuntimes } from "../../application/index.js";
import {
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "../../testing/built-interaction.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";
import { makeFakeExecutorRuntimes } from "../../testing/fake-executors.js";

type Created = {
  readonly receipt: { readonly aggregateRevision: string };
  readonly sessionId: string;
};

/** The fake executors, recording the folder each launch starts in. */
const recordingExecutors =
  (starts: (string | undefined)[]): MakeExecutorRuntimes =>
  (admission, services) =>
    Effect.map(makeFakeExecutorRuntimes(admission, services), (registrations) =>
      registrations.map((registration) => {
        const { runtime } = registration;
        return runtime === undefined
          ? registration
          : {
              ...registration,
              runtime: {
                ...runtime,
                activateSession: (input) => {
                  starts.push(input.startDirectory?.path);
                  return runtime.activateSession(input);
                },
              },
            };
      }),
    );

const cli = (root: string, argv: readonly string[]) =>
  Effect.map(runInteractionTestCli(root, argv), (output) => {
    return interactionCliResult(output);
  });

const workspaceOf = (root: string) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      yield* cli(root, ["project", "list"]),
    ).items;
    const [workspace] = workspaceListResultSchema.parse(
      yield* cli(root, ["workspace", "list", "--project", project?.id ?? ""]),
    ).items;
    return workspace?.id ?? "";
  });

const createAndStart = (
  root: string,
  request: {
    readonly cwd: string;
    readonly executor?: "claude-code" | "codex-cli";
    readonly workspaceId: string;
  },
) =>
  Effect.gen(function* () {
    const created = (yield* cli(root, [
      "session",
      "create",
      "--workspace",
      request.workspaceId,
      "--executor",
      request.executor ?? "codex-cli",
      "--name",
      "Folder session",
      "--cwd",
      request.cwd,
    ])) as Created;
    yield* runInteractionTestCli(root, [
      "session",
      "start",
      created.sessionId,
      "--expected-revision",
      created.receipt.aggregateRevision,
      "--wait",
    ]);
    const shown = (yield* cli(root, [
      "session",
      "show",
      created.sessionId,
    ])) as {
      readonly session?: { readonly state: string; readonly title?: string };
    };
    return shown.session ?? { state: "unknown" };
  });

it.live.skipIf(process.platform !== "linux")(
  "the built CLI starts a Session in its folder and fails closed outside the Workspace root",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-cwd-",
      });
      const starts: (string | undefined)[] = [];
      yield* startFakeExecutorNode(root, recordingExecutors(starts));
      yield* setUpAsPerson(root);
      const repository = `${root}/repository`;
      yield* fs.makeDirectory(`${repository}/packages/sdk`, {
        recursive: true,
      });
      yield* fs.makeDirectory(`${root}/outside`);
      yield* fs.symlink(`${root}/outside`, `${repository}/escape`);
      const workspaceId = yield* workspaceOf(root);

      const inside = yield* createAndStart(root, {
        cwd: "packages/sdk",
        workspaceId,
      });
      expect(inside.state).toBe("running");
      expect(inside.title).toBe("Folder session");
      expect(starts).toEqual([realpathSync(`${repository}/packages/sdk`)]);

      const absolute = yield* createAndStart(root, {
        cwd: `${repository}/packages`,
        workspaceId,
      });
      expect(absolute.state).toBe("running");

      const refused = yield* Effect.forEach(
        ["escape", "missing", "README.md", "/etc"],
        (cwd) =>
          createAndStart(root, { cwd, executor: "claude-code", workspaceId }),
      );
      expect(refused.map((session) => session.state)).toEqual([
        "failed",
        "failed",
        "failed",
        "failed",
      ]);
      expect(starts).toHaveLength(2);

      const bad = yield* runInteractionTestCli(root, [
        "session",
        "create",
        "--workspace",
        workspaceId,
        "--executor",
        "codex-cli",
        "--cwd",
        "../outside",
      ]);
      expect(bad.code).toBe(64);
    }).pipe(Effect.provide(interactionTestPlatform)),
  90_000,
);
