import assert from "node:assert/strict";
import test from "node:test";

import type {
  SkillsSyncConfirmResult,
  SkillsSyncPreviewParameters,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { MaiaClientError } from "../index.js";

import {
  confirmSkillsSyncFanOut,
  previewSkillsSyncFanOut,
  showSkillsSyncFanOut,
  type SkillsSyncNode,
} from "./effect.js";
import { MAX_SKILLS_SYNC_NODES } from "./fan-out.js";

type Change = SkillsSyncPreviewParameters["change"];
type Apply = Extract<Change, { readonly kind: "apply" }>;
type Phase = "confirm" | "preview" | "show";

const digest = (character: string) => `sha256:${character.repeat(64)}`;
const commit = "d".repeat(40);
const setOf = (character: string): Apply => ({
  kind: "apply",
  set: {
    digest: digest(character),
    skills: [
      {
        digest: digest("b"),
        files: [
          { content: "IyBza2lsbA==", digest: digest("a"), path: "SKILL.md" },
        ],
        name: "review",
      },
    ],
    source: { commit },
  },
});
const SET1 = setOf("1");
const SET2 = setOf("2");
const ROLLBACK: Change = { kind: "rollback" };
const WORKSPACE = "team";
const REJECTED = new MaiaClientError("transport_failure", "The Node is down.");

type FakeNode = SkillsSyncNode & {
  readonly confirms: () => number;
  readonly pins: readonly string[];
  readonly receipts: SkillsSyncConfirmResult[];
};

const standing = (tampered: boolean, pinned: number) => {
  if (tampered) return "drift";
  return pinned === 0 ? "unpinned" : "in_sync";
};

/**
 * A Node that keeps what a real one keeps: a stack of pinned digests, a
 * revision, its own proof, and one receipt per confirmation. `conflict` is a
 * local edit in the way; `failing` is a request that errors.
 */
const fakeNode = (
  name: string,
  behavior: {
    readonly conflict?: boolean;
    readonly failing?: Phase;
    readonly tampered?: boolean;
  } = {},
): FakeNode => {
  const pins: string[] = [];
  const receipts: SkillsSyncConfirmResult[] = [];
  let confirmCount = 0;
  const proof = `${name}-proof`.padEnd(43, "P");
  const inputDigest = name.padEnd(64, "e");
  const fail = (phase: Phase) =>
    behavior.failing === phase ? Effect.fail(REJECTED) : Effect.void;
  const revision = () => String(receipts.length);
  return {
    confirm: (parameters) =>
      Effect.gen(function* () {
        confirmCount += 1;
        yield* fail("confirm");
        if (
          parameters.proof !== proof ||
          parameters.inputDigest !== inputDigest
        )
          return yield* Effect.fail(
            new MaiaClientError("remote_error", "Another Node's proof."),
          );
        const previousDigest = pins.at(-1);
        if (parameters.change.kind === "apply")
          pins.push(parameters.change.set.digest);
        else pins.pop();
        const receipt: SkillsSyncConfirmResult = {
          digest: pins.at(-1) ?? digest("0"),
          kind: parameters.change.kind,
          method: "skills.sync.confirm",
          ...(previousDigest === undefined ? {} : { previousDigest }),
          receiptId: `receipt_${name}_${String(receipts.length + 1)}`,
          replayed: false,
          revision: String(receipts.length + 1),
          source: { commit },
          workspace: parameters.workspace,
        };
        receipts.push(receipt);
        return receipt;
      }),
    confirms: () => confirmCount,
    node: name,
    pins,
    preview: (parameters) =>
      Effect.gen(function* () {
        yield* fail("preview");
        return {
          commandId: parameters.commandId,
          digest:
            parameters.change.kind === "apply"
              ? parameters.change.set.digest
              : (pins.at(-2) ?? digest("0")),
          inputDigest,
          kind: parameters.change.kind,
          method: "skills.sync.preview",
          plan: {
            changes: [],
            conflicts: behavior.conflict
              ? [{ name: "review", reason: "edited" }]
              : [],
            proposals: [],
          },
          proof,
          revision: revision(),
          validUntil: "2026-11-19T10:00:30.000Z",
          workspace: parameters.workspace,
        };
      }),
    receipts,
    show: (parameters) =>
      Effect.gen(function* () {
        yield* fail("show");
        return {
          method: "skills.sync.show",
          revision: revision(),
          skills: [],
          state: standing(behavior.tampered === true, pins.length),
          tampered: behavior.tampered === true,
          workspace: parameters.workspace,
        };
      }),
  };
};

const run = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(effect);

const previewInput = (change: Change, commandId = "command_01") => ({
  change,
  commandId,
  workspace: WORKSPACE,
});

const apply = async (
  nodes: readonly FakeNode[],
  change: Change,
  commandId: string,
) => {
  const preview = await run(
    previewSkillsSyncFanOut(nodes, previewInput(change, commandId)),
  );
  return run(confirmSkillsSyncFanOut(nodes, { change, preview }));
};

const failsWith = (code: string) => (error: unknown) =>
  error instanceof MaiaClientError && error.code === code;

void test("a fan-out preview asks each Node on its own state and writes nothing", async () => {
  const a = fakeNode("node-a");
  const b = fakeNode("node-b");
  const fanOut = await run(previewSkillsSyncFanOut([a, b], previewInput(SET1)));
  assert.equal(fanOut.ready, true);
  assert.deepEqual(
    fanOut.nodes.map((entry) => [entry.node, entry.outcome]),
    [
      ["node-a", "ready"],
      ["node-b", "ready"],
    ],
  );
  const proofs = fanOut.nodes.flatMap((entry) =>
    entry.outcome === "failed" ? [] : [entry.preview.proof],
  );
  assert.equal(new Set(proofs).size, 2);
  assert.deepEqual([a.confirms(), b.confirms()], [0, 0]);
  assert.deepEqual([a.pins, b.pins], [[], []]);
});

void test("a confirmation applies on every Node with its own proof and collects one receipt per Node", async () => {
  const a = fakeNode("node-a");
  const b = fakeNode("node-b");
  const first = await apply([a, b], SET1, "command_01");
  assert.equal(first.applied, true);
  assert.deepEqual(
    first.nodes.map((entry) => [entry.node, entry.outcome]),
    [
      ["node-a", "applied"],
      ["node-b", "applied"],
    ],
  );
  await apply([a, b], SET2, "command_02");
  assert.deepEqual([a.receipts.length, b.receipts.length], [2, 2]);
  assert.deepEqual(
    [a.receipts, b.receipts].map((receipts) =>
      receipts.map(({ receiptId }) => receiptId),
    ),
    [
      ["receipt_node-a_1", "receipt_node-a_2"],
      ["receipt_node-b_1", "receipt_node-b_2"],
    ],
  );
  assert.deepEqual(
    [a.pins, b.pins],
    [
      [SET1.set.digest, SET2.set.digest],
      [SET1.set.digest, SET2.set.digest],
    ],
  );
});

void test("a rollback restores the previous digest on every Node, each with its own receipt", async () => {
  const a = fakeNode("node-a");
  const b = fakeNode("node-b");
  await apply([a, b], SET1, "command_01");
  await apply([a, b], SET2, "command_02");
  const rolled = await apply([a, b], ROLLBACK, "command_03");
  assert.equal(rolled.applied, true);
  assert.deepEqual([a.pins, b.pins], [[SET1.set.digest], [SET1.set.digest]]);
  assert.deepEqual(
    [a, b].map((node) => node.receipts.at(-1)),
    [a, b].map((node) => ({
      digest: SET1.set.digest,
      kind: "rollback",
      method: "skills.sync.confirm",
      previousDigest: SET2.set.digest,
      receiptId: `receipt_${node.node}_3`,
      replayed: false,
      revision: "3",
      source: { commit },
      workspace: WORKSPACE,
    })),
  );
});

void test("a Node with a local edit in the way holds the whole fleet and nothing is applied", async () => {
  const a = fakeNode("node-a");
  const b = fakeNode("node-b", { conflict: true });
  const fanOut = await run(previewSkillsSyncFanOut([a, b], previewInput(SET1)));
  assert.equal(fanOut.ready, false);
  assert.deepEqual(
    fanOut.nodes.map((entry) => [entry.node, entry.outcome]),
    [
      ["node-a", "ready"],
      ["node-b", "conflict"],
    ],
  );
  const confirmed = await run(
    confirmSkillsSyncFanOut([a, b], { change: SET1, preview: fanOut }),
  );
  assert.equal(confirmed.applied, false);
  assert.deepEqual(confirmed.nodes, [
    { node: "node-a", outcome: "held", reason: "fleet_held" },
    { node: "node-b", outcome: "held", reason: "conflict" },
  ]);
  assert.deepEqual([a.confirms(), b.confirms()], [0, 0]);
  assert.deepEqual([a.pins, b.pins], [[], []]);
});

void test("a tampered Node reads as drift and holds the fleet", async () => {
  const a = fakeNode("node-a");
  const b = fakeNode("node-b", { conflict: true, tampered: true });
  const shown = await run(
    showSkillsSyncFanOut([a, b], { workspace: WORKSPACE }),
  );
  assert.deepEqual(
    shown.map((entry) =>
      entry.outcome === "shown"
        ? [entry.node, entry.shown.state, entry.shown.tampered]
        : [entry.node, entry.outcome],
    ),
    [
      ["node-a", "unpinned", false],
      ["node-b", "drift", true],
    ],
  );
  const fanOut = await run(previewSkillsSyncFanOut([a, b], previewInput(SET1)));
  assert.deepEqual(
    fanOut.nodes.flatMap((entry) =>
      entry.outcome === "failed"
        ? []
        : [[entry.node, entry.outcome, entry.standing, entry.tampered]],
    ),
    [
      ["node-a", "ready", "unpinned", false],
      ["node-b", "conflict", "drift", true],
    ],
  );
  assert.equal(fanOut.ready, false);
  const confirmed = await run(
    confirmSkillsSyncFanOut([a, b], { change: SET1, preview: fanOut }),
  );
  assert.equal(confirmed.applied, false);
  assert.deepEqual([a.confirms(), b.confirms()], [0, 0]);
});

void test("a Node that cannot be reached shows its own failure and holds the others", async () => {
  const a = fakeNode("node-a");
  const b = fakeNode("node-b", { failing: "preview" });
  const fanOut = await run(previewSkillsSyncFanOut([a, b], previewInput(SET1)));
  assert.equal(fanOut.ready, false);
  assert.deepEqual(fanOut.nodes[1], {
    error: REJECTED,
    node: "node-b",
    outcome: "failed",
  });
  const confirmed = await run(
    confirmSkillsSyncFanOut([a, b], { change: SET1, preview: fanOut }),
  );
  assert.deepEqual(confirmed.nodes, [
    { node: "node-a", outcome: "held", reason: "fleet_held" },
    {
      error: REJECTED,
      node: "node-b",
      outcome: "held",
      reason: "preview_failed",
    },
  ]);
  assert.deepEqual([a.confirms(), b.confirms()], [0, 0]);
});

void test("a Node that fails its confirmation does not hide the Node that applied", async () => {
  const a = fakeNode("node-a");
  const b = fakeNode("node-b", { failing: "confirm" });
  const confirmed = await apply([a, b], SET1, "command_01");
  assert.equal(confirmed.applied, false);
  assert.equal(confirmed.nodes[0]?.outcome, "applied");
  assert.deepEqual(confirmed.nodes[1], {
    error: REJECTED,
    node: "node-b",
    outcome: "failed",
  });
  assert.deepEqual([a.receipts.length, b.receipts.length], [1, 0]);
});

void test("a confirmation cannot name other Nodes than its preview did", async () => {
  const a = fakeNode("node-a");
  const b = fakeNode("node-b");
  const c = fakeNode("node-c");
  const fanOut = await run(previewSkillsSyncFanOut([a, b], previewInput(SET1)));
  await Promise.all(
    [[a], [a, b, c], [a, c]].map((named) =>
      assert.rejects(
        run(confirmSkillsSyncFanOut(named, { change: SET1, preview: fanOut })),
        failsWith("invalid_request"),
      ),
    ),
  );
  assert.deepEqual([a.confirms(), b.confirms(), c.confirms()], [0, 0, 0]);
});

void test("a fan-out names exact Nodes: at least one, a bounded number, none twice", async () => {
  const a = fakeNode("node-a");
  const many = Array.from({ length: MAX_SKILLS_SYNC_NODES + 1 }, (_, index) =>
    fakeNode(`node-${String(index)}`),
  );
  const fanOut = await run(previewSkillsSyncFanOut([a], previewInput(SET1)));
  await Promise.all(
    [[], [a, a], many].flatMap((named) => [
      assert.rejects(
        run(showSkillsSyncFanOut(named, { workspace: WORKSPACE })),
        failsWith("invalid_request"),
      ),
      assert.rejects(
        run(previewSkillsSyncFanOut(named, previewInput(SET1))),
        failsWith("invalid_request"),
      ),
      assert.rejects(
        run(confirmSkillsSyncFanOut(named, { change: SET1, preview: fanOut })),
        failsWith("invalid_request"),
      ),
    ]),
  );
  assert.equal(a.confirms(), 0);
});
