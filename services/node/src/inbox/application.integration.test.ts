import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { type CliIo, runCli } from "@maiaos/cli";
import {
  projectListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { ConfigProvider, Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionTestPlatform,
  interactionTestProfile,
} from "../testing/built-interaction.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../testing/fake-executor-node.js";
import { FAKE_EXECUTOR_APPROVAL_MARKER } from "../testing/fake-executors.js";

// IN1: two whole Nodes, each with its own state under its own root, and the
// real CLI over each Node's socket. `inbox approve` needs a person at a
// terminal, so the CLI runs in this process with a prompt that says yes.

const OTHER = "actor_other_person";
const REFUSED = [
  "resource_not_found",
  "resource_not_found",
  "resource_not_found",
];

type Output = {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
};
type Listed = { readonly items: readonly { readonly itemId: string }[] };

/** One CLI call against the Node under `root`, with a person at the terminal when `person` answers its prompt. */
const maia = (root: string, argv: readonly string[], person?: string) =>
  Effect.gen(function* () {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const io: CliIo = {
      ...(person === undefined
        ? {}
        : { interactive: true, prompt: () => Effect.succeed(person) }),
      stderr: (text) => stderr.push(text),
      stdout: (text) => stdout.push(text),
    };
    const configuration = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord(
        Object.fromEntries([
          ["MAIA_CLI_TEST_RUNTIME_ROOT", root],
          ["MAIA_TEST_MODE", "1"],
        ]),
      ),
    );
    const code = yield* runCli(
      ["--profile", interactionTestProfile, "--json", ...argv],
      "0.0.0",
      io,
    ).pipe(Effect.provide(configuration));
    return { code, stderr: stderr.join(""), stdout: stdout.join("") };
  });

const resultOf = (output: Output): unknown => {
  expect(output.code, output.stderr).toBe(0);
  return (
    JSON.parse(output.stdout) as {
      readonly result: { readonly result: unknown };
    }
  ).result.result;
};

/** The error code a refused call prints on its last stderr line. */
const errorCodeOf = (output: Output): string => {
  expect(output.code).not.toBe(0);
  expect(output.stdout).toBe("");
  const last = output.stderr.trimEnd().split("\n").at(-1) ?? "{}";
  return (JSON.parse(last) as { readonly error: { readonly code: string } })
    .error.code;
};

const idsOf = (output: Output) =>
  (resultOf(output) as Listed).items.map(({ itemId }) => itemId);

/** Reads or writes the Node's own SQLite file, the way a second connection would. */
const withDatabase = <TValue>(
  root: string,
  use: (database: DatabaseSync) => TValue,
): TValue => {
  const { runtimeDirectory } = resolveCurrentLocalNodeProfileLocation({
    profile: interactionTestProfile,
    runtimeRootOverride: root,
  });
  const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"));
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    return use(database);
  } finally {
    database.close();
  }
};

const inboxReceipts = (root: string) =>
  withDatabase(root, (database) =>
    database
      .prepare(
        "SELECT method, actor_id AS actorId, target_id AS targetId FROM command_receipts WHERE method LIKE 'inbox.%'",
      )
      .all(),
  );

/** Polls the open list until it holds `count` items: each approval reaches the inbox after its worker asks. */
const untilItems = (root: string, count: number) => {
  const read: Effect.Effect<readonly string[]> = Effect.gen(function* () {
    const ids = idsOf(yield* maia(root, ["inbox", "list"]));
    if (ids.length >= count) return ids;
    yield* Effect.sleep("50 millis");
    return yield* read;
  });
  return read.pipe(Effect.timeout("20 seconds"));
};

/** A Node as a person sets it up, with two approvals waiting; the second one belongs to another principal. */
const startNode = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix,
    });
    yield* startFakeExecutorNode(root);
    yield* setUpAsPerson(root, 2);
    const [project] = projectListResultSchema.parse(
      resultOf(yield* maia(root, ["project", "list"])),
    ).items;
    const [workspace] = workspaceListResultSchema.parse(
      resultOf(
        yield* maia(root, [
          "workspace",
          "list",
          "--project",
          project?.id ?? "",
        ]),
      ),
    ).items;
    yield* Effect.forEach(["one", "two"], (suffix) =>
      maia(root, [
        "session",
        "create",
        "--workspace",
        workspace?.id ?? "",
        "--harness",
        "codex-cli",
        "--text",
        FAKE_EXECUTOR_APPROVAL_MARKER,
        "--command-id",
        `${prefix}${suffix}`,
      ]).pipe(Effect.map(resultOf)),
    );
    const [mine, foreign] = yield* untilItems(root, 2);
    withDatabase(root, (database) =>
      database
        .prepare("UPDATE inbox_items SET principal_id = ? WHERE item_id = ?")
        .run(OTHER, foreign ?? ""),
    );
    return { foreign: foreign ?? "", mine: mine ?? "", root };
  });

it.live.skipIf(process.platform !== "linux")(
  "the CLI over two Nodes lists nothing of another principal, refuses to show or answer it, answers Node B's approval with one receipt on B alone and drops the settled item from the open list",
  () =>
    Effect.gen(function* () {
      const nodeA = yield* startNode("m-in1a-");
      const nodeB = yield* startNode("m-in1b-");

      // Each Node lists its own person's item and none of the other principal's.
      const listings = yield* Effect.forEach([nodeA, nodeB], (node) =>
        Effect.forEach(["open", "snoozed", "settled"], (state) =>
          Effect.map(
            maia(node.root, ["inbox", "list", "--state", state]),
            idsOf,
          ),
        ),
      );
      expect(listings).toEqual([
        [[nodeA.mine], [], []],
        [[nodeB.mine], [], []],
      ]);

      // Show, approve and deny of the other principal's item find nothing and write nothing.
      const refusals = yield* Effect.forEach([nodeA, nodeB], (node) =>
        Effect.forEach(
          [
            ["inbox", "show", node.foreign],
            ["inbox", "approve", node.foreign, "--command-id", "other-approve"],
            ["inbox", "deny", node.foreign, "--command-id", "other-deny"],
          ],
          (argv) => Effect.map(maia(node.root, argv, "y"), errorCodeOf),
        ),
      );
      expect(refusals).toEqual([REFUSED, REFUSED]);
      expect([inboxReceipts(nodeA.root), inboxReceipts(nodeB.root)]).toEqual([
        [],
        [],
      ]);

      // Node B's approval, answered at the terminal, leaves its receipt on B alone.
      const answered = resultOf(
        yield* maia(
          nodeB.root,
          ["inbox", "approve", nodeB.mine, "--command-id", "approve-b"],
          "y",
        ),
      ) as { readonly approval: { readonly approvalId: string } };
      expect(answered).toMatchObject({
        approval: { status: "approved" },
        delivery: "new",
        item: { itemId: nodeB.mine, state: "settled" },
        method: "inbox.respond",
      });
      expect(inboxReceipts(nodeB.root)).toEqual([
        {
          actorId: "actor_local_user",
          method: "inbox.respond",
          targetId: answered.approval.approvalId,
        },
      ]);
      expect(inboxReceipts(nodeA.root)).toEqual([]);

      // Node A's item stays open. Node B's settled item leaves the open list,
      // where its finished Session now posts an item of its own.
      expect(idsOf(yield* maia(nodeA.root, ["inbox", "list"]))).toEqual([
        nodeA.mine,
      ]);
      expect(idsOf(yield* maia(nodeB.root, ["inbox", "list"]))).not.toContain(
        nodeB.mine,
      );
      expect(
        idsOf(yield* maia(nodeB.root, ["inbox", "list", "--state", "settled"])),
      ).toEqual([nodeB.mine]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  180_000,
);
