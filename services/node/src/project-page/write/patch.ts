import {
  MAX_PROJECT_PAGE_BLOCKS,
  type ProjectPageBlock,
  type ProjectPagePatchOp,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { PageSnapshot } from "../stored/index.js";

type BlockRevisions = Readonly<Record<string, string>>;
type Placement = { readonly after?: string; readonly before?: string };

/** What a patch or a restore leaves: the next snapshot, the block revisions and what changed. */
export type PageChange = {
  readonly blockIds: readonly string[];
  readonly blockRevisions: BlockRevisions;
  readonly snapshot: PageSnapshot;
  readonly summary: readonly string[];
};

const next = (revision: string): string => (BigInt(revision) + 1n).toString();

const notOnPage = (blockId: string) =>
  makeNodeRuntimeError(
    "resource_not_found",
    `The block ${blockId} is not on the Page.`,
  );

const placed = (
  blocks: readonly ProjectPageBlock[],
  block: ProjectPageBlock,
  { after, before }: Placement,
): readonly ProjectPageBlock[] => {
  const anchor = after ?? before;
  if (anchor === undefined) return [...blocks, block];
  const index = blocks.findIndex(({ id }) => id === anchor);
  if (index === -1) throw notOnPage(anchor);
  const at = after === undefined ? index : index + 1;
  return [...blocks.slice(0, at), block, ...blocks.slice(at)];
};

const requireBlock = (
  blocks: readonly ProjectPageBlock[],
  blockId: string,
): ProjectPageBlock => {
  const block = blocks.find(({ id }) => id === blockId);
  if (block === undefined) throw notOnPage(blockId);
  return block;
};

/** `block.set`: the new content under the same id and type, one revision on. */
const setBlock = (
  current: ProjectPageBlock,
  op: Extract<ProjectPagePatchOp, { op: "block.set" }>,
): ProjectPageBlock => {
  if (op.type !== current.type)
    throw makeNodeRuntimeError(
      "frame_invalid",
      `The block ${current.id} is a ${current.type} block; a block never changes its type.`,
    );
  const { blockId: _id, expectedRevision: _expected, op: _op, ...fields } = op;
  return {
    ...current,
    ...fields,
    id: current.id,
    revision: next(current.revision),
  };
};

type Draft = {
  readonly blockRevisions: BlockRevisions;
  readonly snapshot: PageSnapshot;
};

const withBlocks = (
  draft: Draft,
  blocks: readonly ProjectPageBlock[],
  touched?: ProjectPageBlock,
): Draft => {
  if (blocks.length > MAX_PROJECT_PAGE_BLOCKS)
    throw makeNodeRuntimeError(
      "page_limit_exceeded",
      `A Page holds at most ${String(MAX_PROJECT_PAGE_BLOCKS)} blocks.`,
    );
  return {
    blockRevisions:
      touched === undefined
        ? draft.blockRevisions
        : { ...draft.blockRevisions, [touched.id]: touched.revision },
    snapshot: { ...draft.snapshot, blocks },
  };
};

const addBlock = (
  draft: Draft,
  op: Extract<ProjectPagePatchOp, { op: "block.add" }>,
  keeper: string,
): Draft => {
  if (Object.hasOwn(draft.blockRevisions, op.block.id))
    throw makeNodeRuntimeError(
      "page_block_id_taken",
      `The Page used the block id ${op.block.id} before; pick another one.`,
    );
  const block = {
    ...op.block,
    keeper: op.block.keeper ?? keeper,
    revision: "1",
  } as const;
  return withBlocks(draft, placed(draft.snapshot.blocks, block, op), block);
};

const without = (draft: Draft, blockId: string) =>
  draft.snapshot.blocks.filter(({ id }) => id !== blockId);

const setOne = (
  draft: Draft,
  op: Extract<ProjectPagePatchOp, { op: "block.set" }>,
): Draft => {
  const block = setBlock(requireBlock(draft.snapshot.blocks, op.blockId), op);
  const blocks = draft.snapshot.blocks.map((current) =>
    current.id === block.id ? block : current,
  );
  return withBlocks(draft, blocks, block);
};

const moveOne = (
  draft: Draft,
  op: Extract<ProjectPagePatchOp, { op: "block.move" }>,
): Draft => {
  if ((op.after ?? op.before) === op.blockId) throw notOnPage(op.blockId);
  const block = requireBlock(draft.snapshot.blocks, op.blockId);
  return withBlocks(draft, placed(without(draft, op.blockId), block, op));
};

/** One change on the draft; the conflict check ran before any of them. A new block without a keeper gets `keeper`. */
const applyOne = (
  draft: Draft,
  op: ProjectPagePatchOp,
  keeper: string,
): Draft => {
  switch (op.op) {
    case "block.set":
      return setOne(draft, op);
    case "block.add":
      return addBlock(draft, op, keeper);
    case "block.move":
      return moveOne(draft, op);
    case "block.archive":
      requireBlock(draft.snapshot.blocks, op.blockId);
      return withBlocks(draft, without(draft, op.blockId));
    case "page.set": {
      const { purpose, title } = draft.snapshot;
      return {
        ...draft,
        snapshot: {
          ...draft.snapshot,
          purpose: op.purpose ?? purpose,
          title: op.title ?? title,
        },
      };
    }
  }
};

const VERBS = {
  "block.add": "added",
  "block.archive": "archived",
  "block.move": "moved",
  "block.set": "set",
} as const;

const describe = (op: ProjectPagePatchOp): string =>
  op.op === "page.set"
    ? `set the Page's ${op.title === undefined ? "purpose" : "title"}`
    : `${VERBS[op.op]} ${op.op === "block.add" ? op.block.id : op.blockId}`;

/**
 * The changes in order. A change to the layout or the Page moves the
 * structure revision once. An added block that names no keeper gets
 * `keeper`, the writer's own grant.
 */
export const applyPatch = (
  current: Draft,
  ops: readonly ProjectPagePatchOp[],
  keeper: string,
): PageChange => {
  const applied = ops.reduce(
    (draft, op) => applyOne(draft, op, keeper),
    current,
  );
  const structural = ops.some((op) => op.op !== "block.set");
  return {
    blockIds: ops.flatMap((op) => {
      if (op.op === "page.set") return [];
      return [op.op === "block.add" ? op.block.id : op.blockId];
    }),
    blockRevisions: applied.blockRevisions,
    snapshot: structural
      ? {
          ...applied.snapshot,
          structureRevision: next(current.snapshot.structureRevision),
        }
      : applied.snapshot,
    summary: ops.map(describe),
  };
};

const fieldsOf = ({ revision: _revision, ...block }: ProjectPageBlock) => block;

const content = (block: ProjectPageBlock): string =>
  JSON.stringify(fieldsOf(block));

/**
 * The target's blocks: one unchanged from now keeps its revision; one whose
 * content differs, or that returns, moves one past the last revision it ever
 * had, so a writer still holding an older revision conflicts.
 */
const restoredBlocks = (
  current: Draft,
  target: PageSnapshot,
): readonly ProjectPageBlock[] => {
  const now = new Map(
    current.snapshot.blocks.map((block) => [block.id, block]),
  );
  return target.blocks.map((block) => {
    const present = now.get(block.id);
    if (present !== undefined && content(present) === content(block))
      return present;
    return {
      ...block,
      revision: next(current.blockRevisions[block.id] ?? block.revision),
    };
  });
};

/** A new revision equal to `target`, which names the blocks it changed, returned or removed. */
export const restoreTo = (current: Draft, target: PageSnapshot): PageChange => {
  const blocks = restoredBlocks(current, target);
  const unchanged = new Set(current.snapshot.blocks);
  const changed = blocks.filter((block) => !unchanged.has(block));
  const kept = new Set(blocks.map(({ id }) => id));
  const removed = current.snapshot.blocks.filter(({ id }) => !kept.has(id));
  return {
    blockIds: [...changed, ...removed].map(({ id }) => id),
    blockRevisions: {
      ...current.blockRevisions,
      ...Object.fromEntries(changed.map((block) => [block.id, block.revision])),
    },
    snapshot: {
      ...target,
      blocks,
      structureRevision: next(current.snapshot.structureRevision),
    },
    summary: [],
  };
};

/** Each leaf field of a block under its dotted path; an array is one leaf. */
const flatten = (
  prefix: string,
  value: unknown,
): readonly (readonly [string, string])[] =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.entries(value).flatMap(([key, inner]) =>
        flatten(prefix === "" ? key : `${prefix}.${key}`, inner),
      )
    : [[prefix, JSON.stringify(value)]];

/** The fields that differ between two states of a block, such as `body.text` or `purpose`. */
export const diffPaths = (
  before: ProjectPageBlock,
  after: ProjectPageBlock,
): readonly string[] => {
  const left = new Map(flatten("", fieldsOf(before)));
  const right = new Map(flatten("", fieldsOf(after)));
  return [...new Set([...left.keys(), ...right.keys()])]
    .filter((path) => left.get(path) !== right.get(path))
    .sort()
    .slice(0, 32);
};
