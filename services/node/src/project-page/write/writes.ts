import {
  MAX_PROJECT_PAGES,
  MAX_PROJECT_PAGES_TOTAL,
  PROJECT_PAGE_HOME_SLUG,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { PersistedCommandResult } from "../../storage/journal/index.js";
import type {
  ProjectPageRequest,
  ProjectPageResult,
  ProjectPageStoreContext,
} from "../stored/index.js";
import {
  insertPageRow,
  listPageRows,
  type PageRow,
  type PageSnapshot,
  readPageRowBySlug,
  readRevisionRow,
} from "../stored/index.js";
import { requirePage, requireReach } from "../stored/index.js";

import {
  authorizeNewBlocks,
  authorizePageArchive,
  authorizePatch,
  authorizeReservedPage,
  authorizeRestore,
  newBlockKeeper,
  requireOrchestrator,
} from "./authority.js";
import {
  type CommandIdentity,
  commandIdentity,
  commitPageRevision,
  type PageRevisionWrite,
  priorCommand,
  receiptFields,
  writtenPage,
} from "./commit.js";
import { patchConflict } from "./conflict.js";
import { commitMove, movedOrder } from "./move.js";
import { applyPatch, restoreTo } from "./patch.js";

type Write<TMethod extends ProjectPageRequest["method"]> = Extract<
  ProjectPageRequest,
  { readonly method: TMethod }
>;

/** The five Page writes; each runs through the kernel. */
export type ProjectPageWriteRequest = Write<
  | "project.page.archive"
  | "project.page.create"
  | "project.page.move"
  | "project.page.patch"
  | "project.page.restore"
>;
type CurrentPage = { readonly row: PageRow; readonly snapshot: PageSnapshot };

const draftOf = (page: CurrentPage) => ({
  blockRevisions: page.row.blockRevisions,
  snapshot: page.snapshot,
});

const next = (revision: string): string => (BigInt(revision) + 1n).toString();

const archived = (pageId: string) =>
  makeNodeRuntimeError(
    "page_archived",
    `The Page ${pageId} is archived; restore it before changing it.`,
  );

/** The Page a write names, at the Page revision it expects. */
/** Refuses a Page that moved past the revision the caller read; the role check runs before it. */
const requireExpected = (page: CurrentPage, expectedRevision: string): void => {
  const { pageId, revision } = page.row;
  if (revision !== expectedRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The Page ${pageId} stands at revision ${revision}, not the expected revision ${expectedRevision}.`,
      true,
    );
};

const pageLimit = () =>
  makeNodeRuntimeError(
    "page_limit_exceeded",
    `A Project holds at most ${String(MAX_PROJECT_PAGES)} active and ${String(MAX_PROJECT_PAGES_TOTAL)} Pages in all.`,
  );

/** The Project's Pages, when it has room for one more active Page. */
const roomForActive = (
  context: ProjectPageStoreContext,
  projectId: string,
): readonly PageRow[] => {
  const pages = listPageRows(context.database, projectId);
  const active = pages.filter(({ state }) => state === "active").length;
  if (active >= MAX_PROJECT_PAGES) throw pageLimit();
  return pages;
};

/** The position after the Project's last Page, within the Page limits. */
const nextPosition = (context: ProjectPageStoreContext, projectId: string) => {
  const pages = roomForActive(context, projectId);
  if (pages.length >= MAX_PROJECT_PAGES_TOTAL) throw pageLimit();
  return Math.max(-1, ...pages.map(({ position }) => position)) + 1;
};

/** The first revision; its writer keeps a block that names no keeper, and a Session never names `node`. */
const createWrite = (
  context: ProjectPageStoreContext,
  parameters: Write<"project.page.create">["parameters"],
): PageRevisionWrite => {
  const definitions = parameters.blocks ?? [];
  authorizeNewBlocks(context, definitions);
  const keeper = newBlockKeeper(context.caller);
  const blocks = definitions.map((block) => ({
    ...block,
    keeper: block.keeper ?? keeper,
    revision: "1",
  }));
  return {
    blockIds: blocks.map(({ id }) => id),
    blockRevisions: Object.fromEntries(blocks.map(({ id }) => [id, "1"])),
    diffSummary: `created with ${String(blocks.length)} blocks`,
    operation: "project.page.create",
    snapshot: {
      blocks,
      purpose: parameters.purpose,
      state: "active",
      structureRevision: "1",
      title: parameters.title,
    },
  };
};

const insertNewPage = (
  context: ProjectPageStoreContext,
  parameters: Write<"project.page.create">["parameters"],
  identity: CommandIdentity,
): PersistedCommandResult => {
  const { database, newPageId: pageId, now } = context;
  const { projectId, slug } = parameters;
  if (pageId === undefined)
    throw makeNodeRuntimeError("internal_error", "A new Page needs an id.");
  if (readPageRowBySlug(database, projectId, slug) !== undefined)
    throw makeNodeRuntimeError(
      "page_slug_taken",
      `The Project has a Page ${slug} already.`,
    );
  const position = nextPosition(context, projectId);
  const write = createWrite(context, parameters);
  const insert = () => {
    insertPageRow(database, {
      blockRevisions: write.blockRevisions,
      createdAt: now,
      pageId,
      position,
      projectId,
      slug,
    });
  };
  const target = { insert, pageId, projectId };
  return commitPageRevision(context, { identity, target, write });
};

const patchRevision = (
  context: ProjectPageStoreContext,
  parameters: Write<"project.page.patch">["parameters"],
  identity: CommandIdentity,
) => {
  const page = requirePage(context, parameters);
  authorizeReservedPage(context, page.row.slug, "changes");
  if (page.row.state === "archived") throw archived(page.row.pageId);
  authorizePatch(context, page, parameters.ops);
  const conflict = patchConflict(context.database, {
    page: page.row,
    parameters,
    snapshot: page.snapshot,
  });
  if (conflict !== undefined) return conflict;
  const change = applyPatch(
    draftOf(page),
    parameters.ops,
    newBlockKeeper(context.caller, page.row.slug),
  );
  return commitPageRevision(context, {
    identity,
    target: page,
    write: {
      ...change,
      diffSummary: change.summary.join("; ").slice(0, 1024),
      operation: "project.page.patch",
    },
  });
};

const archiveWrite = ({ row, snapshot }: CurrentPage): PageRevisionWrite => ({
  blockIds: [],
  blockRevisions: row.blockRevisions,
  diffSummary: "archived the Page",
  operation: "project.page.archive",
  snapshot: {
    ...snapshot,
    state: "archived",
    structureRevision: next(snapshot.structureRevision),
  },
});

/** Archives a Page and keeps every revision; a restore brings it back. The Home stays. */
const archiveRevision = (
  context: ProjectPageStoreContext,
  parameters: Write<"project.page.archive">["parameters"],
  identity: CommandIdentity,
) => {
  const page = requirePage(context, parameters);
  authorizePageArchive(context, page);
  if (page.row.slug === PROJECT_PAGE_HOME_SLUG)
    throw makeNodeRuntimeError(
      "page_home_required",
      "Every Project keeps its Home Page; archive its blocks instead.",
    );
  if (page.row.state === "archived") throw archived(page.row.pageId);
  requireExpected(page, parameters.expectedRevision);
  return commitPageRevision(context, {
    identity,
    target: page,
    write: archiveWrite(page),
  });
};

/** The earlier revision a restore returns to, when the Project has room for it to be active. */
const earlierRevision = (
  context: ProjectPageStoreContext,
  row: PageRow,
  toRevision: string,
) => {
  const target = readRevisionRow(context.database, row.pageId, toRevision);
  if (target === undefined || BigInt(toRevision) >= BigInt(row.revision))
    throw makeNodeRuntimeError(
      "resource_not_found",
      `The Page has no earlier revision ${toRevision}.`,
    );
  if (row.state === "archived" && target.snapshot.state === "active")
    roomForActive(context, row.projectId);
  return target;
};

/** A new revision equal to an older one; history keeps every revision between them. */
const restoreRevision = (
  context: ProjectPageStoreContext,
  parameters: Write<"project.page.restore">["parameters"],
  identity: CommandIdentity,
) => {
  const { expectedRevision, toRevision } = parameters;
  const page = requirePage(context, parameters);
  authorizeReservedPage(context, page.row.slug, "restores");
  const target = earlierRevision(context, page.row, toRevision);
  authorizeRestore(context, page, target.snapshot);
  requireExpected(page, expectedRevision);
  const change = restoreTo(draftOf(page), target.snapshot);
  return commitPageRevision(context, {
    identity,
    target: page,
    write: {
      ...change,
      diffSummary: `restored revision ${toRevision}`,
      operation: "project.page.restore",
    },
  });
};

/** A new command's change: its checks, then its revision, receipt and event, or a patch's conflict. */
const commitWrite = (
  context: ProjectPageStoreContext,
  request: ProjectPageWriteRequest,
  identity: CommandIdentity,
) => {
  switch (request.method) {
    case "project.page.create":
      requireOrchestrator(context, "creates a Page");
      authorizeReservedPage(context, request.parameters.slug, "creates");
      return insertNewPage(context, request.parameters, identity);
    case "project.page.patch":
      return patchRevision(context, request.parameters, identity);
    case "project.page.archive":
      return archiveRevision(context, request.parameters, identity);
    case "project.page.restore":
      return restoreRevision(context, request.parameters, identity);
    case "project.page.move":
      return commitMove(context, request.parameters, identity);
  }
};

/** A patch's answer past its receipt: the blocks it named and the Page it left. */
const patchedOf = (
  context: ProjectPageStoreContext,
  persisted: PersistedCommandResult,
) => {
  const { entry, page } = writtenPage(context, persisted);
  return { blockIds: entry.blockIds, outcome: "applied" as const, page };
};

/** The answer to a committed command, new or replayed. */
const resultOf = (
  context: ProjectPageStoreContext,
  request: ProjectPageWriteRequest,
  persisted: PersistedCommandResult,
): ProjectPageResult => {
  const fields = receiptFields(request.parameters.commandId, persisted);
  switch (request.method) {
    case "project.page.move":
      return {
        ...fields,
        ...movedOrder(context, request.parameters),
        method: request.method,
      };
    case "project.page.patch":
      return {
        ...fields,
        ...patchedOf(context, persisted),
        method: request.method,
      };
    case "project.page.archive":
    case "project.page.create":
    case "project.page.restore":
      return {
        ...fields,
        method: request.method,
        page: writtenPage(context, persisted).page,
      };
  }
};

/**
 * A command ID already used: its first answer, or a conflict when the
 * caller or input differ; `undefined` for a new one. The scope check runs
 * first, so a caller outside the Project learns nothing from a replay.
 */
export const replayPageWrite = (
  context: ProjectPageStoreContext,
  request: ProjectPageWriteRequest,
): ProjectPageResult | undefined => {
  requireReach(context, request.parameters.projectId);
  const persisted = priorCommand(context, commandIdentity(context, request));
  return persisted === undefined
    ? undefined
    : resultOf(context, request, persisted);
};

/**
 * A new command inside the transaction the kernel holds, after its replay
 * found none. A patch whose blocks moved past what it expected answers which
 * ones; blocks it does not name never conflict, so writers of different
 * blocks both land.
 */
export const applyPageWrite = (
  context: ProjectPageStoreContext,
  request: ProjectPageWriteRequest,
): ProjectPageResult => {
  const persisted = commitWrite(
    context,
    request,
    commandIdentity(context, request),
  );
  return "outcome" in persisted
    ? persisted
    : resultOf(context, request, persisted);
};
