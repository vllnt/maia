import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "../../testing/built-interaction.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";

type Page<TItem> = { readonly items: readonly TItem[] };
type Grant = { readonly state: string };
type Pool = {
  readonly members: readonly string[];
  readonly mode: string;
  readonly revision: string;
};
type Confirmed = {
  readonly delivery: string;
  readonly pool: Pool;
  readonly receipt: unknown;
};

const run = (root: string, argv: readonly string[], input?: unknown) =>
  runInteractionTestCli(root, ["connection", ...argv], input);

const ok = <TResult>(root: string, argv: readonly string[], input?: unknown) =>
  Effect.map(
    run(root, argv, input),
    (output) => interactionCliResult(output) as TResult,
  );

const failure = (root: string, argv: readonly string[], input: unknown) =>
  Effect.map(run(root, argv, input), interactionCliError);

const projectIdOf = (root: string) =>
  Effect.map(
    runInteractionTestCli(root, ["project", "list"]),
    (output) =>
      (interactionCliResult(output) as Page<{ readonly id: string }>).items[0]
        ?.id ?? "",
  );

/** A pool change as a person makes it: preview it, then confirm the piped preview. */
type PoolChange = {
  readonly commandId: string;
  readonly members: readonly string[];
  readonly mode: "off" | "rotate" | "single";
};

const previewPool = (root: string, projectId: string, change: PoolChange) =>
  ok<unknown>(root, [
    "pool",
    "set",
    ...change.members,
    "--project",
    projectId,
    "--mode",
    change.mode,
    "--command-id",
    change.commandId,
    "--dry-run",
  ]);

const confirmPool = (root: string, preview: unknown) =>
  ok<Confirmed>(root, ["pool", "set", "--confirm-stdin"], preview);

const listPools = (root: string, projectId: string) =>
  Effect.map(
    ok<Page<Pool>>(root, ["pool", "list", "--project", projectId]),
    (page) => page.items,
  );

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "the built CLI lists grants and creates, changes and turns off a pool through preview, confirmation and receipt",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-access-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const projectId = yield* projectIdOf(root);

      const grants = yield* ok<Page<Grant>>(root, [
        "grant",
        "list",
        "--project",
        projectId,
      ]);
      expect(grants.items.map((grant) => grant.state)).toEqual([
        "active",
        "active",
      ]);
      expect(yield* listPools(root, projectId)).toEqual([]);

      // Create: a rotating pool over both granted accounts.
      const created = yield* confirmPool(
        root,
        yield* previewPool(root, projectId, {
          commandId: "command_pool_create",
          members: ["codex-1", "claude-1"],
          mode: "rotate",
        }),
      );
      expect(created).toMatchObject({
        delivery: "new",
        pool: { mode: "rotate", revision: "1" },
      });
      expect(created.pool.members).toHaveLength(2);
      expect(created.receipt).toMatchObject({
        method: "connection.pool.set.confirm",
        state: "succeeded",
        target: { type: "connection_pool" },
      });
      expect(yield* listPools(root, projectId)).toMatchObject([
        { mode: "rotate", revision: "1" },
      ]);

      // Two previews against revision 1: the first to confirm wins, the other is stale.
      const toSingle = yield* previewPool(root, projectId, {
        commandId: "command_pool_single",
        members: ["codex-1"],
        mode: "single",
      });
      const toOff = yield* previewPool(root, projectId, {
        commandId: "command_pool_off",
        members: [],
        mode: "off",
      });
      const single = yield* confirmPool(root, toSingle);
      expect(single).toMatchObject({
        delivery: "new",
        pool: { members: expect.any(Array), mode: "single", revision: "2" },
      });
      expect(single.pool.members).toHaveLength(1);
      expect(
        yield* failure(root, ["pool", "set", "--confirm-stdin"], toOff),
      ).toBe("storage_conflict");
      expect(yield* listPools(root, projectId)).toMatchObject([
        { mode: "single", revision: "2" },
      ]);

      // Retry with the same preview and command ID: the first receipt, no second change.
      const replay = yield* confirmPool(root, toSingle);
      expect(replay).toEqual({ ...single, delivery: "duplicate" });
      expect(yield* listPools(root, projectId)).toMatchObject([
        { revision: "2" },
      ]);

      // Remove: `off` keeps the row and moves the revision on.
      const off = yield* confirmPool(
        root,
        yield* previewPool(root, projectId, {
          commandId: "command_pool_off_again",
          members: [],
          mode: "off",
        }),
      );
      expect(off).toMatchObject({
        delivery: "new",
        pool: { members: [], mode: "off", revision: "3" },
      });
      expect(yield* listPools(root, projectId)).toMatchObject([
        { mode: "off", revision: "3" },
      ]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  60_000,
);
