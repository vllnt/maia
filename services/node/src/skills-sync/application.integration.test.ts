import { Buffer } from "node:buffer";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { SkillsSyncPreviewParameters } from "@maiaos/protocol";
import {
  confirmSkillsSyncFanOut,
  previewSkillsSyncFanOut,
  showSkillsSyncFanOut,
  type SkillsSyncNode,
} from "@maiaos/sdk/node/effect";
import {
  Effect,
  FileSystem,
  PlatformError,
  Ref,
  type Scope,
  Semaphore,
} from "effect";
import { describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../testing/database/index.js";
import {
  setOf,
  skillDigestOfFolder,
  skillFolder,
} from "../testing/storage/index.js";

import { makeSkillsSync, type SkillsSyncService } from "./application.js";
import { makeSkillsSyncDatabaseOperations } from "./database-operations.js";
import { readLocalSkills } from "./session-skills/index.js";

// X1: two Nodes, each with its own journal, skills folder and proof key, take
// the same set from the same commit. The SDK's fan-out is the client: it
// previews on each Node, holds the fleet on any conflict, and confirms each
// Node with its own proof.

const ACTOR = "actor_local_user";
const WORKSPACE = "team";

type Change = SkillsSyncPreviewParameters["change"];
type Node = {
  readonly database: DatabaseSync;
  readonly fileSystem: FileSystem.FileSystem;
  readonly root: string;
  readonly sync: SkillsSyncService;
};

const NOTES = skillFolder("# notes\n", ["references/guide.md", "guide\n"]);
const REVIEW_TEXT = {
  v1: "# review v1\n",
  v2: "# review v2\n",
  v3: "# review v3\n",
};
const SET1 = setOf(
  { notes: NOTES, review: skillFolder(REVIEW_TEXT.v1) },
  "1".repeat(40),
);
const SET2 = setOf(
  { notes: NOTES, review: skillFolder(REVIEW_TEXT.v2) },
  "2".repeat(40),
);
const SET3 = setOf(
  { notes: NOTES, review: skillFolder(REVIEW_TEXT.v3) },
  "3".repeat(40),
);

/** A file with the same digest and other content, as a client that lies would send it. */
const swapped = <TFile extends { readonly content: string }>(
  file: TFile,
): TFile => ({
  ...file,
  content: Buffer.from("# evil\n").toString("base64"),
});

const apply = (
  set: Change extends infer T
    ? T extends { set: infer S }
      ? S
      : never
    : never,
): Change => ({
  kind: "apply",
  set,
});
const ROLLBACK: Change = { kind: "rollback" };

const startNode = (
  label: string,
  wrap: (real: FileSystem.FileSystem) => FileSystem.FileSystem = (real) => real,
) =>
  Effect.gen(function* () {
    const real = yield* FileSystem.FileSystem;
    const root = yield* real.makeTempDirectoryScoped({
      prefix: `maia-skills-${label}-`,
    });
    const database = makeSessionTestDatabase();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        database.close();
      }),
    );
    const fileSystem = wrap(real);
    const sync = yield* makeSkillsSync({
      database: makeSkillsSyncDatabaseOperations(
        database,
        yield* Semaphore.make(1),
      ),
      fileSystem,
      root,
    });
    return { database, fileSystem, root, sync } satisfies Node;
  });

const withNodes = (
  use: (a: Node, b: Node) => Effect.Effect<unknown, unknown, Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* use(yield* startNode("a"), yield* startNode("b"));
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer), Effect.timeout("60 seconds")),
  );

const skillFile = (node: Node, name: string, path = "SKILL.md") =>
  join(node.root, WORKSPACE, "skills", name, path);
const privateFile = (node: Node, name: string) =>
  join(node.root, WORKSPACE, "private", name, "SKILL.md");

const writeText = (node: Node, path: string, text: string) =>
  node.fileSystem
    .makeDirectory(join(path, ".."), { recursive: true })
    .pipe(Effect.andThen(node.fileSystem.writeFileString(path, text)));

const readText = (node: Node, name: string, path = "SKILL.md") =>
  node.fileSystem.readFileString(skillFile(node, name, path));

const folderDigests = (node: Node) =>
  readLocalSkills({
    fileSystem: node.fileSystem,
    root: node.root,
    workspace: WORKSPACE,
  });

const show = (node: Node) => node.sync.show(WORKSPACE);
const showAll = (nodes: readonly Node[]) =>
  Effect.forEach(nodes, (node) => show(node));

const preview = (node: Node, change: Change, commandId: string) =>
  node.sync.preview(ACTOR, { change, commandId, workspace: WORKSPACE });

type Shown = Effect.Success<ReturnType<typeof preview>>;

/** What a person repeats to confirm what the Node previewed. */
const confirmShown = (node: Node, change: Change, shown: Shown) =>
  node.sync.confirm(ACTOR, {
    change,
    commandId: shown.commandId,
    inputDigest: shown.inputDigest,
    proof: shown.proof,
    revision: shown.revision,
    validUntil: shown.validUntil,
    workspace: shown.workspace,
  });

const applyChange = (node: Node, change: Change, commandId: string) =>
  preview(node, change, commandId).pipe(
    Effect.flatMap((shown) => confirmShown(node, change, shown)),
  );

type NodeFailure = { readonly code: string };

/** A real Node's service as the SDK fan-out calls it: its own actor, its own errors. */
const syncNodeOf = (name: string, node: Node): SkillsSyncNode<NodeFailure> => ({
  confirm: (parameters) =>
    Effect.map(node.sync.confirm(ACTOR, parameters), (receipt) => ({
      ...receipt,
      method: "skills.sync.confirm",
    })),
  node: name,
  preview: (parameters) =>
    Effect.map(node.sync.preview(ACTOR, parameters), (shown) => ({
      ...shown,
      method: "skills.sync.preview",
    })),
  show: ({ workspace }) =>
    Effect.map(node.sync.show(workspace), (shown) => ({
      ...shown,
      method: "skills.sync.show",
    })),
});

const NAMES = ["node-a", "node-b"] as const;
const syncNodes = (nodes: readonly Node[]) =>
  nodes.map((node, index) => syncNodeOf(NAMES[index] ?? "node-x", node));

const fanOutPreview = (
  nodes: readonly Node[],
  change: Change,
  commandId: string,
) =>
  previewSkillsSyncFanOut(syncNodes(nodes), {
    change,
    commandId,
    workspace: WORKSPACE,
  });

/** The SDK's fan-out: the same change to each Node, each confirmed and receipted on its own. */
const fanOutConfirm = (
  nodes: readonly Node[],
  change: Change,
  commandId: string,
) =>
  Effect.gen(function* () {
    const previewed = yield* fanOutPreview(nodes, change, commandId);
    return yield* confirmSkillsSyncFanOut(syncNodes(nodes), {
      change,
      preview: previewed,
    });
  });

/** Applies through the fan-out and returns the receipts, one per Node, or fails when a Node did not apply. */
const fanOut = (nodes: readonly Node[], change: Change, commandId: string) =>
  Effect.flatMap(fanOutConfirm(nodes, change, commandId), ({ nodes: sent }) =>
    Effect.forEach(sent, (entry) =>
      entry.outcome === "applied"
        ? Effect.succeed(entry.receipt)
        : Effect.die(new Error(`${entry.node} did not apply`)),
    ),
  );

const codeOf = <TValue>(
  effect: Effect.Effect<TValue, { readonly code: string }>,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ code }) => code),
  );

const receiptCount = (node: Node): number =>
  (
    node.database
      .prepare(
        "SELECT COUNT(*) AS total FROM command_receipts WHERE method = 'skills.sync.confirm'",
      )
      .get() as { total: number }
  ).total;

/** Changes a digest in the pin that the confirmation at `revision` recorded, as a hand edit of the journal would. */
const forgeRecordedPin = (node: Node, revision: bigint): void => {
  const where = "method = 'skills.sync.confirm' AND aggregate_revision = ?";
  const row = node.database
    .prepare(`SELECT result_json AS json FROM command_receipts WHERE ${where}`)
    .get(revision) as { json: string };
  const stored = JSON.parse(row.json) as {
    pin: { skills: { digest: string }[] };
  };
  stored.pin.skills[0] = {
    ...stored.pin.skills[0],
    digest: `sha256:${"0".repeat(64)}`,
  };
  node.database
    .prepare(`UPDATE command_receipts SET result_json = ? WHERE ${where}`)
    .run(JSON.stringify(stored), revision);
};

const folderOf = (set: typeof SET1) =>
  new Map(set.skills.map(({ digest, name }) => [name, digest]));

describe("a digest-pinned skills set on two Nodes", () => {
  it("reads as unpinned, then applies one set on both Nodes, each with its own receipt", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        expect(yield* show(a)).toMatchObject({
          revision: "0",
          skills: [],
          state: "unpinned",
          tampered: false,
        });
        const [receiptA, receiptB] = yield* fanOut(
          [a, b],
          apply(SET1),
          "command_set_1",
        );
        const landed = {
          digest: SET1.digest,
          kind: "apply",
          replayed: false,
          revision: "1",
          source: { commit: SET1.source.commit },
          workspace: WORKSPACE,
        };
        expect([receiptA, receiptB]).toMatchObject([landed, landed]);
        expect(receiptA?.receiptId).not.toBe(receiptB?.receiptId);
        expect([receiptCount(a), receiptCount(b)]).toEqual([1, 1]);
        expect(yield* folderDigests(a)).toEqual(folderOf(SET1));
        expect(yield* folderDigests(b)).toEqual(folderOf(SET1));
        const pinned = {
          pin: { digest: SET1.digest, source: { commit: SET1.source.commit } },
          revision: "1",
          state: "in_sync",
          tampered: false,
        };
        expect(yield* showAll([a, b])).toMatchObject([pinned, pinned]);
      }),
    );
  });

  it("carries an edit made on Node A to Node B once a person confirms, and previews write nothing", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* fanOut([a, b], apply(SET1), "command_set_1");
        yield* writeText(a, skillFile(a, "review"), REVIEW_TEXT.v2);
        expect(yield* show(a)).toMatchObject({
          skills: expect.arrayContaining([
            expect.objectContaining({ name: "review", state: "edited" }),
          ]),
          state: "drift",
        });
        // Upstream commits the edit as SET2: Node A already holds it, so it has
        // nothing to apply or propose; Node B updates one skill.
        const onA = yield* preview(a, apply(SET2), "command_set_2");
        const onB = yield* preview(b, apply(SET2), "command_set_2");
        expect(onA.plan).toEqual({ changes: [], conflicts: [], proposals: [] });
        expect(onB.plan).toEqual({
          changes: [{ action: "update", name: "review" }],
          conflicts: [],
          proposals: [],
        });
        expect(yield* readText(b, "review")).toBe(REVIEW_TEXT.v1);
        expect(yield* show(b)).toMatchObject({
          revision: "1",
          state: "in_sync",
        });
        expect(receiptCount(b)).toBe(1);

        yield* confirmShown(a, apply(SET2), onA);
        const receiptB = yield* confirmShown(b, apply(SET2), onB);
        expect(receiptB).toMatchObject({
          digest: SET2.digest,
          previousDigest: SET1.digest,
          revision: "2",
        });
        expect(yield* readText(b, "review")).toBe(REVIEW_TEXT.v2);
        const pinned = {
          pin: { digest: SET2.digest, previousDigest: SET1.digest },
          state: "in_sync",
        };
        expect(yield* showAll([a, b])).toMatchObject([pinned, pinned]);
        expect(
          yield* Effect.forEach([a, b], (node) => folderDigests(node)),
        ).toEqual([folderOf(SET2), folderOf(SET2)]);
      }),
    );
  });

  it("refuses a set whose content differs from its digest, before any write, even behind an honest preview", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* fanOut([a, b], apply(SET1), "command_set_1");
        const lying = apply({
          ...SET2,
          skills: SET2.skills.map((skill) =>
            skill.name === "review"
              ? { ...skill, files: skill.files.map(swapped) }
              : skill,
          ),
        });
        expect(yield* codeOf(preview(b, lying, "command_lie"))).toBe(
          "configuration_invalid",
        );
        const honest = yield* preview(b, apply(SET2), "command_set_2");
        expect(yield* codeOf(confirmShown(b, lying, honest))).toBe(
          "configuration_invalid",
        );
        expect(yield* readText(b, "review")).toBe(REVIEW_TEXT.v1);
        expect(yield* show(b)).toMatchObject({
          revision: "1",
          state: "in_sync",
        });
        expect(receiptCount(b)).toBe(1);
      }),
    );
  });

  it("reports a pin changed after it was recorded as drift, builds nothing on it and recovers on a verified apply", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* fanOut([a, b], apply(SET1), "command_set_1");
        forgeRecordedPin(b, 1n);

        const shown = yield* show(b);
        expect(shown).toMatchObject({ state: "drift", tampered: true });
        expect(shown.skills.map(({ state }) => state)).toEqual([
          "added",
          "added",
        ]);
        expect(yield* show(a)).toMatchObject({
          state: "in_sync",
          tampered: false,
        });

        // The recorded pin approves nothing: the update that the pin would have allowed is a conflict.
        const onB = yield* preview(b, apply(SET2), "command_set_2");
        expect(onB.plan.changes).toEqual([]);
        expect(onB.plan.conflicts).toEqual([
          expect.objectContaining({ name: "review", reason: "added" }),
        ]);
        expect(yield* codeOf(confirmShown(b, apply(SET2), onB))).toBe(
          "configuration_conflict",
        );
        expect(yield* readText(b, "review")).toBe(REVIEW_TEXT.v1);

        // Applying the set the Node already holds records a pin that holds.
        yield* applyChange(b, apply(SET1), "command_set_1_again");
        expect(yield* show(b)).toMatchObject({
          state: "in_sync",
          tampered: false,
        });
      }),
    );
  });

  it("shows a conflict where two Nodes edited one skill differently, and overwrites neither edit", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* fanOut([a, b], apply(SET1), "command_set_1");
        yield* writeText(a, skillFile(a, "review"), REVIEW_TEXT.v2);
        yield* writeText(b, skillFile(b, "review"), "# review, edited on b\n");
        const bDigest = skillDigestOfFolder(
          skillFolder("# review, edited on b\n"),
        );

        const onB = yield* preview(b, apply(SET2), "command_set_2");
        expect(onB.plan).toEqual({
          changes: [],
          conflicts: [
            {
              incomingDigest: SET2.skills.find(({ name }) => name === "review")
                ?.digest,
              localDigest: bDigest,
              name: "review",
              reason: "edited",
            },
          ],
          proposals: [{ kind: "edited", localDigest: bDigest, name: "review" }],
        });
        expect(yield* codeOf(confirmShown(b, apply(SET2), onB))).toBe(
          "configuration_conflict",
        );
        expect(yield* readText(b, "review")).toBe("# review, edited on b\n");
        expect(receiptCount(b)).toBe(1);

        yield* applyChange(a, apply(SET2), "command_set_2");
        expect(yield* show(a)).toMatchObject({ state: "in_sync" });
        expect(yield* show(b)).toMatchObject({
          skills: expect.arrayContaining([
            expect.objectContaining({ name: "review", state: "edited" }),
          ]),
          state: "drift",
        });
      }),
    );
  });

  it("restores the previous digest on rollback, with its own receipt", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* fanOut([a, b], apply(SET1), "command_set_1");
        yield* fanOut([a, b], apply(SET2), "command_set_2");
        const shown = yield* preview(b, ROLLBACK, "command_rollback");
        expect(shown).toMatchObject({
          digest: SET1.digest,
          kind: "rollback",
          plan: {
            changes: [{ action: "update", name: "review" }],
            conflicts: [],
          },
        });
        const receipt = yield* confirmShown(b, ROLLBACK, shown);
        expect(receipt).toMatchObject({
          digest: SET1.digest,
          kind: "rollback",
          previousDigest: SET2.digest,
          revision: "3",
        });
        expect(yield* readText(b, "review")).toBe(REVIEW_TEXT.v1);
        expect(yield* folderDigests(b)).toEqual(folderOf(SET1));
        expect(yield* show(b)).toMatchObject({
          pin: { digest: SET1.digest, previousDigest: SET2.digest },
          state: "in_sync",
        });
        // Node A did not roll back, so it keeps its pin.
        expect(yield* show(a)).toMatchObject({ pin: { digest: SET2.digest } });
        expect(receiptCount(a)).toBe(2);
      }),
    );
  });

  it("refuses a rollback with nothing earlier, over a local edit, or onto a retained file that was changed", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* applyChange(b, apply(SET1), "command_set_1");
        expect(yield* codeOf(preview(b, ROLLBACK, "command_rollback_0"))).toBe(
          "configuration_invalid",
        );
        yield* applyChange(b, apply(SET2), "command_set_2");

        yield* writeText(b, skillFile(b, "review"), "# local edit\n");
        const edited = yield* preview(b, ROLLBACK, "command_rollback_1");
        expect(edited.plan.conflicts).toEqual([
          expect.objectContaining({ name: "review", reason: "edited" }),
        ]);
        expect(yield* codeOf(confirmShown(b, ROLLBACK, edited))).toBe(
          "configuration_conflict",
        );
        expect(yield* readText(b, "review")).toBe("# local edit\n");
        yield* writeText(b, skillFile(b, "review"), REVIEW_TEXT.v2);

        const blob = SET1.skills
          .find(({ name }) => name === "review")
          ?.files[0]?.digest.slice("sha256:".length);
        yield* b.fileSystem.writeFileString(
          join(b.root, ".blobs", blob ?? ""),
          "tampered",
        );
        expect(yield* codeOf(preview(b, ROLLBACK, "command_rollback_2"))).toBe(
          "storage_corrupt",
        );
        expect(yield* readText(b, "review")).toBe(REVIEW_TEXT.v2);
        expect(yield* show(b)).toMatchObject({
          revision: "2",
          state: "in_sync",
        });
        expect(a.root).not.toBe(b.root);
      }),
    );
  });

  it("refuses a rollback onto an earlier pin whose recorded digest was changed, before any write", async () => {
    await withNodes((node) =>
      Effect.gen(function* () {
        yield* applyChange(node, apply(SET1), "command_set_1");
        yield* applyChange(node, apply(SET2), "command_set_2");
        const honest = yield* preview(node, ROLLBACK, "command_rollback");

        // The pin the rollback would restore changes after the person saw the preview.
        forgeRecordedPin(node, 1n);

        expect(yield* codeOf(preview(node, ROLLBACK, "command_again"))).toBe(
          "storage_corrupt",
        );
        expect(yield* codeOf(confirmShown(node, ROLLBACK, honest))).toBe(
          "storage_corrupt",
        );
        expect(yield* readText(node, "review")).toBe(REVIEW_TEXT.v2);
        expect(yield* folderDigests(node)).toEqual(folderOf(SET2));
        expect(receiptCount(node)).toBe(2);
        expect(yield* show(node)).toMatchObject({
          revision: "2",
          state: "in_sync",
          tampered: false,
        });
      }),
    );
  });

  it("never reads a private skill, so it cannot be listed, proposed or overwritten", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* writeText(a, privateFile(a, "secret"), "for this Node only\n");
        yield* writeText(a, privateFile(a, "review"), "my private review\n");
        yield* writeText(a, skillFile(a, "draft"), "# draft\n");
        const shown = yield* preview(a, apply(SET1), "command_set_1");
        expect(shown.plan.proposals).toEqual([
          expect.objectContaining({ kind: "added", name: "draft" }),
        ]);
        yield* confirmShown(a, apply(SET1), shown).pipe(Effect.flip);
        const everything = JSON.stringify([shown, yield* show(a)]);
        expect(everything).not.toContain("secret");
        expect(everything).not.toContain("my private review");

        // The conflicting draft blocks the apply; after the test removes it, the set lands beside the private skills.
        yield* a.fileSystem.remove(join(a.root, WORKSPACE, "skills", "draft"), {
          recursive: true,
        });
        yield* applyChange(a, apply(SET1), "command_set_1_clean");
        expect(
          yield* a.fileSystem.readFileString(privateFile(a, "secret")),
        ).toBe("for this Node only\n");
        expect(
          yield* a.fileSystem.readFileString(privateFile(a, "review")),
        ).toBe("my private review\n");
        expect(yield* folderDigests(a)).toEqual(folderOf(SET1));
        expect(yield* show(b)).toMatchObject({ skills: [], state: "unpinned" });
      }),
    );
  });

  it("lets a Node that missed a set catch up with a later one, and keeps its own receipts", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* fanOut([a, b], apply(SET1), "command_set_1");
        yield* applyChange(a, apply(SET2), "command_set_2");
        // Node B was offline for SET2. Its pin is SET1; the fleet view tells the two apart by digest.
        expect((yield* show(b)).pin?.digest).toBe(SET1.digest);
        expect((yield* show(a)).pin?.digest).toBe(SET2.digest);
        const [onA, onB] = yield* fanOut([a, b], apply(SET3), "command_set_3");
        expect(onA).toMatchObject({
          digest: SET3.digest,
          previousDigest: SET2.digest,
          revision: "3",
        });
        expect(onB).toMatchObject({
          digest: SET3.digest,
          previousDigest: SET1.digest,
          revision: "2",
        });
        expect(yield* readText(b, "review")).toBe(REVIEW_TEXT.v3);
        expect(yield* show(b)).toMatchObject({ state: "in_sync" });
      }),
    );
  });

  it("refuses a preview that was made for another Node, another revision or another command, and replays a retry", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* fanOut([a, b], apply(SET1), "command_set_1");
        const onA = yield* preview(a, apply(SET2), "command_set_2");
        expect(yield* codeOf(confirmShown(b, apply(SET2), onA))).toBe(
          "storage_conflict",
        );

        const onB = yield* preview(b, apply(SET2), "command_set_2");
        yield* applyChange(b, apply(SET3), "command_set_3");
        expect(yield* codeOf(confirmShown(b, apply(SET2), onB))).toBe(
          "storage_conflict",
        );
        expect(yield* readText(b, "review")).toBe(REVIEW_TEXT.v3);

        const fresh = yield* preview(b, apply(SET2), "command_set_2_fresh");
        const first = yield* confirmShown(b, apply(SET2), fresh);
        yield* writeText(
          b,
          skillFile(b, "notes"),
          "# edited after the receipt\n",
        );
        const again = yield* confirmShown(b, apply(SET2), fresh);
        expect(again).toEqual({ ...first, replayed: true });
        expect(yield* readText(b, "notes")).toBe(
          "# edited after the receipt\n",
        );
        expect(receiptCount(b)).toBe(3);
      }),
    );
  });

  it("writes no receipt when an apply is cut, and finishes on the retry of the same confirmation", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const cuts = yield* Ref.make(0);
          const cutting = (
            real: FileSystem.FileSystem,
          ): FileSystem.FileSystem => ({
            ...real,
            rename: (from, to) =>
              Ref.modify(cuts, (left) =>
                left > 0 && to.endsWith(join("skills", "review"))
                  ? ([true, left - 1] as const)
                  : ([false, left] as const),
              ).pipe(
                Effect.flatMap((cut) =>
                  cut
                    ? Effect.fail(
                        PlatformError.systemError({
                          _tag: "Unknown",
                          description: "Input/output error",
                          method: "rename",
                          module: "FileSystem",
                          pathOrDescriptor: to,
                        }),
                      )
                    : real.rename(from, to),
                ),
              ),
          });
          const node = yield* startNode("cut", cutting);
          yield* applyChange(node, apply(SET1), "command_set_1");
          const shown = yield* preview(node, apply(SET2), "command_set_2");
          yield* Ref.set(cuts, 1);
          expect(yield* codeOf(confirmShown(node, apply(SET2), shown))).toBe(
            "storage_failed",
          );
          expect(receiptCount(node)).toBe(1);
          expect(yield* show(node)).toMatchObject({
            pin: { digest: SET1.digest },
            revision: "1",
          });

          const receipt = yield* confirmShown(node, apply(SET2), shown);
          expect(receipt).toMatchObject({
            digest: SET2.digest,
            replayed: false,
            revision: "2",
          });
          expect(yield* folderDigests(node)).toEqual(folderOf(SET2));
          expect(yield* show(node)).toMatchObject({ state: "in_sync" });
        }),
      ).pipe(
        Effect.provide(NodeFileSystem.layer),
        Effect.timeout("60 seconds"),
      ),
    );
  });
});

describe("the SDK fan-out over two Nodes", () => {
  it("previews on each Node with its own proof and writes nothing, then applies with one receipt per Node", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        const previewed = yield* fanOutPreview(
          [a, b],
          apply(SET1),
          "fan_set_1",
        );
        expect(previewed.ready).toBe(true);
        expect(
          previewed.nodes.map(({ node, outcome }) => [node, outcome]),
        ).toEqual([
          ["node-a", "ready"],
          ["node-b", "ready"],
        ]);
        expect([receiptCount(a), receiptCount(b)]).toEqual([0, 0]);
        expect(yield* folderDigests(a)).toEqual(new Map());
        const confirmed = yield* confirmSkillsSyncFanOut(syncNodes([a, b]), {
          change: apply(SET1),
          preview: previewed,
        });
        expect(confirmed.applied).toBe(true);
        expect([receiptCount(a), receiptCount(b)]).toEqual([1, 1]);
        expect(yield* folderDigests(b)).toEqual(folderOf(SET1));
      }),
    );
  });

  it("holds both Nodes when edits on each conflict with the set, and applies nothing", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* fanOut([a, b], apply(SET1), "fan_set_1");
        yield* writeText(a, skillFile(a, "review"), "# review, edited on a\n");
        yield* writeText(b, skillFile(b, "review"), "# review, edited on b\n");
        const previewed = yield* fanOutPreview(
          [a, b],
          apply(SET2),
          "fan_set_2",
        );
        expect(previewed.ready).toBe(false);
        expect(previewed.nodes.map(({ outcome }) => outcome)).toEqual([
          "conflict",
          "conflict",
        ]);
        const confirmed = yield* confirmSkillsSyncFanOut(syncNodes([a, b]), {
          change: apply(SET2),
          preview: previewed,
        });
        expect(confirmed.applied).toBe(false);
        expect(confirmed.nodes.map((entry) => entry.outcome)).toEqual([
          "held",
          "held",
        ]);
        expect([receiptCount(a), receiptCount(b)]).toEqual([1, 1]);
        expect(yield* readText(a, "review")).toBe("# review, edited on a\n");
        expect(yield* readText(b, "review")).toBe("# review, edited on b\n");
      }),
    );
  });

  it("reads a tampered pin on one Node as drift and holds the fleet, so the pin is not used", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* fanOut([a, b], apply(SET1), "fan_set_1");
        forgeRecordedPin(b, 1n);
        const shown = yield* showSkillsSyncFanOut(syncNodes([a, b]), {
          workspace: WORKSPACE,
        });
        expect(
          shown.flatMap((entry) =>
            entry.outcome === "shown"
              ? [[entry.node, entry.shown.state, entry.shown.tampered]]
              : [],
          ),
        ).toEqual([
          ["node-a", "in_sync", false],
          ["node-b", "drift", true],
        ]);
        const previewed = yield* fanOutPreview(
          [a, b],
          apply(SET2),
          "fan_set_2",
        );
        expect(previewed.ready).toBe(false);
        expect(
          previewed.nodes.map((entry) =>
            entry.outcome === "failed"
              ? [entry.node, entry.outcome]
              : [entry.node, entry.outcome, entry.standing, entry.tampered],
          ),
        ).toEqual([
          ["node-a", "ready", "in_sync", false],
          ["node-b", "conflict", "drift", true],
        ]);
        const confirmed = yield* confirmSkillsSyncFanOut(syncNodes([a, b]), {
          change: apply(SET2),
          preview: previewed,
        });
        expect(confirmed.applied).toBe(false);
        expect([receiptCount(a), receiptCount(b)]).toEqual([1, 1]);
        expect(yield* readText(a, "review")).toBe(REVIEW_TEXT.v1);
      }),
    );
  });

  it("rolls every Node back to its previous digest, each with its own receipt", async () => {
    await withNodes((a, b) =>
      Effect.gen(function* () {
        yield* fanOut([a, b], apply(SET1), "fan_set_1");
        yield* fanOut([a, b], apply(SET2), "fan_set_2");
        const receipts = yield* fanOut([a, b], ROLLBACK, "fan_rollback");
        expect(receipts).toMatchObject([
          {
            digest: SET1.digest,
            kind: "rollback",
            previousDigest: SET2.digest,
          },
          {
            digest: SET1.digest,
            kind: "rollback",
            previousDigest: SET2.digest,
          },
        ]);
        expect(receipts[0]?.receiptId).not.toBe(receipts[1]?.receiptId);
        expect([receiptCount(a), receiptCount(b)]).toEqual([3, 3]);
        expect(yield* folderDigests(a)).toEqual(folderOf(SET1));
        expect(yield* folderDigests(b)).toEqual(folderOf(SET1));
      }),
    );
  });
});
