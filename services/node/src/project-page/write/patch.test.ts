import type { ProjectPageBlock } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import type { PageSnapshot } from "../stored/index.js";

import { applyPatch, diffPaths, restoreTo } from "./patch.js";

const note = (id: string, text: string, revision = "1"): ProjectPageBlock => ({
  body: { text },
  id,
  keeper: "node",
  purpose: "A note.",
  revision,
  type: "markdown",
});

/** Block revisions by id; block ids are snake case, which object keys may not be. */
const revisions = (
  entries: readonly (readonly [string, string])[],
): Readonly<Record<string, string>> => Object.fromEntries(entries);

const PAGE: PageSnapshot = {
  blocks: [note("blk_a", "a"), note("blk_b", "b")],
  purpose: "A test Page.",
  state: "active",
  structureRevision: "1",
  title: "Test",
};

const DRAFT = {
  blockRevisions: revisions([
    ["blk_a", "1"],
    ["blk_b", "1"],
    ["blk_gone", "4"],
  ]),
  snapshot: PAGE,
};

/** A patch on the draft by a writer whose own grant keeps the blocks it adds. */
const patch = (ops: Parameters<typeof applyPatch>[1]) =>
  applyPatch(DRAFT, ops, "session:session_01");

const reuse = () => patch([{ block: note("blk_gone", "x"), op: "block.add" }]);

const retype = () =>
  patch([
    {
      blockId: "blk_a",
      body: { items: [] },
      expectedRevision: "1",
      op: "block.set",
      type: "status",
    },
  ]);

const missing = () =>
  patch([{ blockId: "blk_none", expectedRevision: "1", op: "block.archive" }]);

const idsOf = (snapshot: PageSnapshot) => snapshot.blocks.map(({ id }) => id);

describe("applyPatch", () => {
  it("moves the set block's revision and leaves the structure revision", () => {
    const change = patch([
      {
        blockId: "blk_b",
        body: { text: "b2" },
        expectedRevision: "1",
        op: "block.set",
        type: "markdown",
      },
    ]);
    expect(change.snapshot.structureRevision).toBe("1");
    expect(change.blockIds).toEqual(["blk_b"]);
    expect(change.blockRevisions).toMatchObject(
      revisions([
        ["blk_a", "1"],
        ["blk_b", "2"],
      ]),
    );
    expect(change.snapshot.blocks[1]).toEqual(note("blk_b", "b2", "2"));
  });

  it("moves the structure revision once for several layout changes", () => {
    const change = patch([
      { before: "blk_a", block: note("blk_c", "c"), op: "block.add" },
      { after: "blk_b", blockId: "blk_a", op: "block.move" },
      { op: "page.set", title: "Renamed" },
    ]);
    expect(idsOf(change.snapshot)).toEqual(["blk_c", "blk_b", "blk_a"]);
    expect(change.snapshot.structureRevision).toBe("2");
    expect(change.snapshot.title).toBe("Renamed");
    expect(change.summary).toEqual([
      "added blk_c",
      "moved blk_a",
      "set the Page's title",
    ]);
  });

  it("refuses an id the Page used before, a type change and a missing block", () => {
    expect(reuse).toThrow(
      expect.objectContaining({ code: "page_block_id_taken" }),
    );
    expect(retype).toThrow(expect.objectContaining({ code: "frame_invalid" }));
    expect(missing).toThrow(
      expect.objectContaining({ code: "resource_not_found" }),
    );
  });
});

describe("restoreTo", () => {
  it("keeps unchanged blocks and moves changed ones past their last revision", () => {
    const current = {
      blockRevisions: revisions([
        ["blk_a", "3"],
        ["blk_b", "1"],
        ["blk_c", "1"],
      ]),
      snapshot: {
        ...PAGE,
        blocks: [
          note("blk_a", "a3", "3"),
          note("blk_b", "b"),
          note("blk_c", "c"),
        ],
        structureRevision: "2",
      },
    };
    const change = restoreTo(current, PAGE);
    expect(change.snapshot.blocks).toEqual([
      note("blk_a", "a", "4"),
      note("blk_b", "b"),
    ]);
    expect(change.blockIds).toEqual(["blk_a", "blk_c"]);
    expect(change.blockRevisions).toMatchObject(
      revisions([
        ["blk_a", "4"],
        ["blk_c", "1"],
      ]),
    );
    expect(change.snapshot.structureRevision).toBe("3");
  });
});

describe("diffPaths", () => {
  it("names each leaf field that differs", () => {
    expect(
      diffPaths(note("blk_a", "a"), {
        ...note("blk_a", "b", "2"),
        purpose: "Another note.",
      }),
    ).toEqual(["body.text", "purpose"]);
    expect(diffPaths(note("blk_a", "a"), note("blk_a", "a", "5"))).toEqual([]);
  });
});
