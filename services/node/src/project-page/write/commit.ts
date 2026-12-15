import { Buffer } from "node:buffer";

import {
  PROJECT_PAGE_AGGREGATE_TYPE,
  type ProjectPage,
  type ProjectPageHistoryEntry,
} from "@maiaos/protocol";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  MAX_PROJECT_PAGE_STATE_BYTES,
  type ProjectPageRequest,
  type ProjectPageStoreContext,
} from "../stored/index.js";
import {
  insertRevisionRow,
  namedActor,
  pageOf,
  type PageRow,
  type PageSnapshot,
  readPageRow,
  readRevisionRow,
  updatePageRow,
} from "../stored/index.js";

type WriteMethod = Exclude<
  ProjectPageRequest["method"],
  "project.page.history" | "project.page.list" | "project.page.show"
>;

/** The command a write journals: the caller, the method and every parameter. */
export const commandIdentity = (
  context: ProjectPageStoreContext,
  request: Extract<ProjectPageRequest, { readonly method: WriteMethod }>,
) => ({
  actorId: context.caller.actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(
    canonicalJson([
      "maia.project-page/command/v1",
      context.caller.actorId,
      request.method,
      request.parameters,
    ]),
  ),
});
export type CommandIdentity = ReturnType<typeof commandIdentity>;

/** The receipt of a command this caller already sent with the same input, if any. */
export const priorCommand = (
  context: ProjectPageStoreContext,
  identity: CommandIdentity,
): PersistedCommandResult | undefined =>
  findPersistedCommand(context.database, identity);

/** The Page as a committed command left it, for a new write and a replay alike, its author named as a read names it. */
export const writtenPage = (
  context: ProjectPageStoreContext,
  persisted: PersistedCommandResult,
): { readonly entry: ProjectPageHistoryEntry; readonly page: ProjectPage } => {
  const row = readPageRow(context.database, persisted.targetId);
  const revision = readRevisionRow(
    context.database,
    persisted.targetId,
    persisted.aggregateRevision,
  );
  if (row === undefined || revision === undefined)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Page a receipt names is missing.",
    );
  const actor = namedActor(context.database, revision.actor);
  return {
    entry: { ...revision, actor },
    page: { ...pageOf(row, revision), updatedBy: actor },
  };
};

export const receiptFields = (
  commandId: string,
  persisted: PersistedCommandResult,
) => ({
  commandId,
  delivery: persisted.duplicate ? ("duplicate" as const) : ("new" as const),
  receipt: commandReceiptFromPersisted(commandId, persisted),
});

export const requireStateSize = (snapshot: PageSnapshot): void => {
  if (
    Buffer.byteLength(JSON.stringify(snapshot)) > MAX_PROJECT_PAGE_STATE_BYTES
  )
    throw makeNodeRuntimeError(
      "page_limit_exceeded",
      `A Page stays within ${String(MAX_PROJECT_PAGE_STATE_BYTES)} bytes.`,
    );
};

/**
 * Refuses a create, patch or restore that leaves a `live` block it names
 * bound to a Project other than the Page's: a binding reads its own Page's
 * Project alone. No stored revision holds such a block, so a restore never
 * brings one back: before KNOWLEDGE K2 a binding's `params` took no
 * `projectId`, and since then every write passes here. A show still refuses
 * the read of one, should a block ever name another Project.
 */
const requireProjectBindings = (
  write: PageRevisionWrite,
  projectId: string,
): void => {
  const named = new Set(write.blockIds);
  const foreign = write.snapshot.blocks.find(
    (block) =>
      named.has(block.id) &&
      block.type === "live" &&
      block.body.params?.projectId !== undefined &&
      block.body.params.projectId !== projectId,
  );
  if (foreign !== undefined)
    throw makeNodeRuntimeError(
      "frame_invalid",
      `The live block ${foreign.id} names another Project; a binding reads its Page's Project.`,
    );
};

/** One Page revision: what it leaves, which blocks it names and the line history shows. */
export type PageRevisionWrite = {
  readonly blockIds: readonly string[];
  readonly blockRevisions: PageRow["blockRevisions"];
  readonly diffSummary: string;
  readonly operation: ProjectPageHistoryEntry["operation"];
  readonly snapshot: PageSnapshot;
};

/** A new Page and the insert that writes its row, or a Page that already has one. */
export type PageTarget =
  | {
      readonly insert: () => void;
      readonly pageId: string;
      readonly projectId: string;
    }
  | { readonly row: PageRow };

/** The journal compared the Page's revision; the row takes the new state. */
const advanceOrInsert = (
  context: ProjectPageStoreContext,
  target: PageTarget,
  next: Pick<PageRow, "blockRevisions" | "state">,
): void => {
  if ("row" in target) updatePageRow(context.database, target.row.pageId, next);
  else target.insert();
};

type RevisionPlan = {
  readonly expected: bigint;
  readonly identity: CommandIdentity;
  readonly pageId: string;
  readonly projectId: string;
  readonly revision: string;
  readonly write: PageRevisionWrite;
};

/** The command, its `project.page.changed` event, which carries ids and no content, and its result. */
const journalInput = (plan: RevisionPlan) => ({
  ...plan.identity,
  aggregateId: plan.pageId,
  aggregateType: PROJECT_PAGE_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    blockIds: plan.write.blockIds,
    pageId: plan.pageId,
    projectId: plan.projectId,
    revision: plan.revision,
  }),
  eventType: "project.page.changed",
  resultJson: JSON.stringify({ pageId: plan.pageId, revision: plan.revision }),
  targetId: plan.pageId,
  targetType: PROJECT_PAGE_AGGREGATE_TYPE,
});

const revisionRow = (
  context: ProjectPageStoreContext,
  plan: RevisionPlan,
  recordedAt: string,
) => ({
  actor: context.caller.actor,
  at: recordedAt,
  blockIds: plan.write.blockIds,
  commandId: plan.identity.commandId,
  diffSummary: plan.write.diffSummary,
  operation: plan.write.operation,
  pageId: plan.pageId,
  revision: plan.revision,
  snapshot: plan.write.snapshot,
});

const planOf = (input: {
  readonly identity: CommandIdentity;
  readonly target: PageTarget;
  readonly write: PageRevisionWrite;
}): RevisionPlan => {
  const { identity, target, write } = input;
  const { pageId, projectId } = "row" in target ? target.row : target;
  const expected = BigInt("row" in target ? target.row.revision : "0");
  return {
    expected,
    identity,
    pageId,
    projectId,
    revision: (expected + 1n).toString(),
    write,
  };
};

/** The Page's stream stands at the revision its row records. */
const requireStream = (
  context: ProjectPageStoreContext,
  plan: RevisionPlan,
): void => {
  const stream = getAggregateRevision(context.database, {
    aggregateId: plan.pageId,
    aggregateType: PROJECT_PAGE_AGGREGATE_TYPE,
  });
  if (BigInt(stream ?? "0") !== plan.expected)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The aggregate revision changed before the command was committed.",
      true,
    );
};

/**
 * Journals one Page revision with its receipt and `project.page.changed`
 * event in the transaction the kernel holds. The Page's stream must stand
 * at the row's revision: 0 for a new Page, which its insert writes, the
 * current one for any other.
 */
export const commitPageRevision = (
  context: ProjectPageStoreContext,
  input: {
    readonly identity: CommandIdentity;
    readonly target: PageTarget;
    readonly write: PageRevisionWrite;
  },
): PersistedCommandResult => {
  const { target, write } = input;
  requireStateSize(write.snapshot);
  const plan = planOf(input);
  requireProjectBindings(write, plan.projectId);
  requireStream(context, plan);
  advanceOrInsert(context, target, {
    blockRevisions: write.blockRevisions,
    state: write.snapshot.state,
  });
  insertRevisionRow(context.database, revisionRow(context, plan, context.now));
  return commitCommandInCurrentTransaction(
    context.database,
    journalInput(plan),
    context.now,
  );
};
