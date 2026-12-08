import type { DatabaseSync } from "node:sqlite";

import {
  PROJECT_PAGE_REVISION_CONFLICT,
  type ProjectPageBlock,
  type ProjectPageBlockConflict,
  type ProjectPagePatchOp,
  type ProjectPagePatchResult,
} from "@maiaos/protocol";

import {
  CONFLICT_HISTORY_DEPTH,
  type ProjectPageRequestOf,
} from "../stored/index.js";
import {
  blockAtRevision,
  lastWriterOf,
  namedActor,
  type PageRow,
  type PageSnapshot,
} from "../stored/index.js";

import { diffPaths } from "./patch.js";

type Patch = ProjectPageRequestOf<"project.page.patch">;
type Guarded = Extract<
  ProjectPagePatchOp,
  { op: "block.archive" | "block.set" }
>;
type PatchConflict = Extract<ProjectPagePatchResult, { outcome: "conflict" }>;

const isGuarded = (op: ProjectPagePatchOp): op is Guarded =>
  op.op === "block.set" || op.op === "block.archive";

/** The fields that changed since the expected revision, while the recent history still holds it. */
const changedFields = (
  database: DatabaseSync,
  pageId: string,
  change: {
    readonly current: ProjectPageBlock;
    readonly op: Guarded;
  },
): readonly string[] => {
  const { current, op } = change;
  const before = blockAtRevision(database, {
    blockId: op.blockId,
    depth: CONFLICT_HISTORY_DEPTH,
    pageId,
    revision: op.expectedRevision,
  });
  return before === undefined ? [] : diffPaths(before, current);
};

/**
 * One block whose revision moved past the expected one: its current content
 * (none once archived), its last writer and the fields that differ.
 */
const blockConflict =
  (database: DatabaseSync, page: PageRow, snapshot: PageSnapshot) =>
  (op: Guarded): readonly ProjectPageBlockConflict[] => {
    const current = snapshot.blocks.find(({ id }) => id === op.blockId);
    if (current?.revision === op.expectedRevision) return [];
    if (
      current === undefined &&
      !Object.hasOwn(page.blockRevisions, op.blockId)
    )
      return [];
    const writer = lastWriterOf(database, page.pageId, op.blockId);
    const changedBy =
      writer === undefined ? undefined : namedActor(database, writer);
    return [
      {
        blockId: op.blockId,
        ...(changedBy === undefined ? {} : { changedBy }),
        ...(current === undefined ? {} : { current }),
        diff:
          current === undefined
            ? []
            : changedFields(database, page.pageId, { current, op }),
        expectedRevision: op.expectedRevision,
      },
    ];
  };

/** The structure revision a structure change expected, when the Page moved past it. */
const structureConflict = (parameters: Patch, snapshot: PageSnapshot) => {
  const expected = parameters.expectedStructureRevision;
  const moved =
    parameters.ops.some((op) => !isGuarded(op)) &&
    expected !== snapshot.structureRevision;
  return moved && expected !== undefined
    ? { structure: { current: snapshot.structureRevision, expected } }
    : {};
};

/**
 * The refusal a patch answers with when a block it names, or the Page's
 * structure, moved past what it expected; the Node writes nothing. An
 * unknown block is not a conflict: the patch fails on it instead.
 */
export const patchConflict = (
  database: DatabaseSync,
  input: {
    readonly page: PageRow;
    readonly parameters: Patch;
    readonly snapshot: PageSnapshot;
  },
): PatchConflict | undefined => {
  const { page, parameters, snapshot } = input;
  const conflicts = parameters.ops
    .filter(isGuarded)
    .flatMap(blockConflict(database, page, snapshot));
  const structure = structureConflict(parameters, snapshot);
  if (conflicts.length === 0 && !("structure" in structure)) return undefined;
  return {
    code: PROJECT_PAGE_REVISION_CONFLICT,
    conflicts,
    method: "project.page.patch",
    outcome: "conflict",
    pageId: page.pageId,
    pageRevision: page.revision,
    ...structure,
  };
};
