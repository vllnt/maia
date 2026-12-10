import {
  type ProjectPageBlock,
  type ProjectPageBlockDefinition,
  type ProjectPagePatchOp,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type {
  PageRow,
  PageSnapshot,
  ProjectPageCaller,
  ProjectPageSession,
  ProjectPageStoreContext,
} from "../stored/index.js";
import {
  memoryOwnerAgentOfSlug,
  OPERATOR_PROFILE_SLUG,
  readRevisionRow,
} from "../stored/index.js";

/**
 * What a Session may change on a Page (KNOWLEDGE K1). A person changes
 * anything. A Session changes the blocks whose keeper or editors name its
 * Agent (`agent:<agent-id>`) or itself (`session:<id>`); a block's keeper
 * alone archives it or changes its keeper or editors. An orchestrator also
 * adds blocks, moves the blocks it keeps, creates and orders Pages, and sets,
 * archives or restores the layout of the Pages it created.
 */

type Change =
  | {
      readonly block: ProjectPageBlock;
      readonly handsOn: boolean;
      readonly kind: "set";
    }
  | { readonly block: ProjectPageBlock; readonly kind: "archive" | "move" }
  | { readonly kind: "add" | "page" };

type CurrentPage = { readonly row: PageRow; readonly snapshot: PageSnapshot };

const denied = (message: string) =>
  makeNodeRuntimeError(SESSION_ROLE_DENIED_ERROR_CODE, message);

const grantsOf = (session: ProjectPageSession): ReadonlySet<string> =>
  new Set([
    `session:${session.sessionId}`,
    ...(session.agentId === undefined ? [] : [`agent:${session.agentId}`]),
  ]);

const keeps = (grants: ReadonlySet<string>, block: ProjectPageBlock) =>
  grants.has(block.keeper);

const edits = (grants: ReadonlySet<string>, block: ProjectPageBlock) =>
  keeps(grants, block) ||
  (block.editors ?? []).some((grant) => grants.has(grant));

/** Whether the Session, or another Session of its Agent, created the Page. */
const createdBy = (
  context: ProjectPageStoreContext,
  session: ProjectPageSession,
  pageId: string,
): boolean => {
  const actor = readRevisionRow(context.database, pageId, "1")?.actor;
  return (
    actor !== undefined &&
    (actor.sessionId === session.sessionId ||
      (session.agentId !== undefined && actor.agent === session.agentId))
  );
};

/** A person and an orchestrator Session reach this change; a worker never does. */
export const requireOrchestrator = (
  context: ProjectPageStoreContext,
  what: string,
): void => {
  const { session } = context.caller;
  if (session !== undefined && session.role !== "orchestrator")
    throw denied(`A worker Session never ${what}.`);
};

type SetChange = Extract<Change, { readonly kind: "set" }>;

const requireKeeper = (
  grants: ReadonlySet<string>,
  block: ProjectPageBlock,
  what: string,
): void => {
  if (!keeps(grants, block))
    throw denied(`The keeper of the block ${block.id} alone ${what}.`);
};

const requireEditor = (grants: ReadonlySet<string>, change: SetChange) => {
  if (!edits(grants, change.block))
    throw denied(
      `The block ${change.block.id} names neither this Session nor its Agent as keeper or editor.`,
    );
  if (change.handsOn)
    requireKeeper(grants, change.block, "changes its keeper or editors");
};

const requirePageCreator = (
  context: ProjectPageStoreContext,
  session: ProjectPageSession,
  page: CurrentPage,
): void => {
  requireOrchestrator(context, "changes a Page's title, purpose or state");
  if (!createdBy(context, session, page.row.pageId))
    throw denied(
      "A Session changes the title, purpose or state of a Page it or its Agent created, and of no other.",
    );
};

const requireChange = (
  context: ProjectPageStoreContext,
  page: CurrentPage,
  change: Change,
): void => {
  const { session } = context.caller;
  if (session === undefined) return;
  const grants = grantsOf(session);
  switch (change.kind) {
    case "set":
      requireEditor(grants, change);
      return;
    case "archive":
      requireKeeper(grants, change.block, "archives it");
      return;
    case "add":
      requireOrchestrator(context, "adds a block");
      return;
    case "move":
      requireOrchestrator(context, "moves a block");
      requireKeeper(grants, change.block, "moves it");
      return;
    case "page":
      requirePageCreator(context, session, page);
      return;
  }
};

const sameText = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

const handsOn = (
  block: ProjectPageBlock,
  next: { readonly editors?: readonly string[]; readonly keeper?: string },
): boolean =>
  (next.keeper !== undefined && next.keeper !== block.keeper) ||
  (next.editors !== undefined && !sameText(next.editors, block.editors ?? []));

const changeOf = (
  blocks: ReadonlyMap<string, ProjectPageBlock>,
  op: ProjectPagePatchOp,
): Change | undefined => {
  if (op.op === "block.add") return { kind: "add" };
  if (op.op === "page.set") return { kind: "page" };
  const block = blocks.get(op.blockId);
  if (block === undefined) return undefined;
  if (op.op === "block.set")
    return { block, handsOn: handsOn(block, op), kind: "set" };
  return { block, kind: op.op === "block.move" ? "move" : "archive" };
};

const byId = (snapshot: PageSnapshot) =>
  new Map(snapshot.blocks.map((block) => [block.id, block]));

const RESERVED_SLUG =
  "The Node reserves agent-*-memory slugs for Agent memory Pages.";

/** Whether a person, never a Session or a bot, makes the request. */
const isPerson = ({ actor, session }: ProjectPageCaller): boolean =>
  session === undefined &&
  actor.principal.kind === "person" &&
  actor.sessionId === undefined &&
  actor.agent === undefined;

/**
 * Reserves memory slugs on create across all callers and restricts their
 * writes to the owner Agent or an operator. A person alone creates, archives,
 * restores or moves the Operator Profile Page; `authorizePatch` checks each
 * change to its blocks.
 */
export const authorizeReservedPage = (
  { caller }: ProjectPageStoreContext,
  slug: string,
  what: string,
): void => {
  const { session } = caller;
  if (slug === OPERATOR_PROFILE_SLUG && what !== "changes" && !isPerson(caller))
    throw denied(`Only a person ${what} the Operator Profile Page.`);
  const owner = memoryOwnerAgentOfSlug(slug);
  if (owner === undefined) return;
  if (what === "creates")
    throw session === undefined
      ? makeNodeRuntimeError("frame_invalid", RESERVED_SLUG)
      : denied(RESERVED_SLUG);
  if (session !== undefined && session.agentId !== owner)
    throw denied(`Only Agent ${owner} or an operator ${what} this Page.`);
};

export const newBlockKeeper = (
  { actor, session }: ProjectPageCaller,
  slug?: string,
): string => {
  const owner = slug === undefined ? undefined : memoryOwnerAgentOfSlug(slug);
  if (owner !== undefined) return `agent:${owner}`;
  return session === undefined
    ? `person:${actor.principal.id}`
    : `session:${session.sessionId}`;
};

/**
 * A Session never hands a block to `node`: no Session keeps or edits a block
 * the Node keeps, so the writer would lock itself out of its own block.
 */
const refuseNodeKeeper = (
  context: ProjectPageStoreContext,
  blockId: string,
  keeper: string | undefined,
): void => {
  if (context.caller.session !== undefined && keeper === "node")
    throw denied(
      `A Session never names node as the keeper of the block ${blockId}: no Session could change it after. Leave keeper out to keep it yourself, or name an Agent or a person.`,
    );
};

/** Refuses the blocks of a Session's new Page that name `node` as keeper. */
export const authorizeNewBlocks = (
  context: ProjectPageStoreContext,
  blocks: readonly ProjectPageBlockDefinition[],
): void => {
  blocks.forEach(({ id, keeper }) => {
    refuseNodeKeeper(context, id, keeper);
  });
};

/** The block a change names and the keeper it gives that block, if any. */
const keeperOf = (
  op: ProjectPagePatchOp,
): undefined | { readonly blockId: string; readonly keeper?: string } => {
  if (op.op === "block.add")
    return {
      blockId: op.block.id,
      ...(op.block.keeper === undefined ? {} : { keeper: op.block.keeper }),
    };
  if (op.op !== "block.set") return undefined;
  return {
    blockId: op.blockId,
    ...(op.keeper === undefined ? {} : { keeper: op.keeper }),
  };
};

/** Refuses a Session's or bot's change to the Operator Profile's title, purpose, settings or rules. */
const refuseProfileBlocks = (
  context: ProjectPageStoreContext,
  page: CurrentPage,
  ops: readonly ProjectPagePatchOp[],
): void => {
  if (page.row.slug !== OPERATOR_PROFILE_SLUG || isPerson(context.caller))
    return;
  ops.forEach((op) => {
    if (op.op === "page.set")
      throw denied(
        "A person alone sets the Operator Profile's title or purpose.",
      );
    const blockId = op.op === "block.add" ? op.block.id : op.blockId;
    if (/^blk_profile_(?:settings|rules)/u.test(blockId))
      throw denied(`A person alone writes the Operator Profile ${blockId}.`);
  });
};

/**
 * Refuses a Session's patch that names a change its role or grants do not
 * reach, or that hands a block to `node`, before the conflict check and
 * before the Node writes anything. A block that is not on the Page fails
 * later, as it does for a person.
 */
export const authorizePatch = (
  context: ProjectPageStoreContext,
  page: CurrentPage,
  ops: readonly ProjectPagePatchOp[],
): void => {
  refuseProfileBlocks(context, page, ops);
  if (context.caller.session === undefined) return;
  ops.forEach((op) => {
    const named = keeperOf(op);
    if (named !== undefined)
      refuseNodeKeeper(context, named.blockId, named.keeper);
  });
  const blocks = byId(page.snapshot);
  ops.forEach((op) => {
    const change = changeOf(blocks, op);
    if (change !== undefined) requireChange(context, page, change);
  });
};

/** Archiving a whole Page is a change to its state. */
export const authorizePageArchive = (
  context: ProjectPageStoreContext,
  page: CurrentPage,
): void => {
  authorizeReservedPage(context, page.row.slug, "archives");
  requireOrchestrator(context, "archives a Page");
  requireChange(context, page, { kind: "page" });
};

const fieldsOf = ({ revision: _revision, ...block }: ProjectPageBlock) => block;

/** The blocks both snapshots hold, in the order each holds them. */
const reordered = (current: PageSnapshot, target: PageSnapshot): boolean => {
  const kept = new Set(target.blocks.map(({ id }) => id));
  const before = current.blocks
    .map(({ id }) => id)
    .filter((id) => kept.has(id));
  const now = new Set(before);
  const after = target.blocks.map(({ id }) => id).filter((id) => now.has(id));
  return !sameText(before, after);
};

/** What a restore does to each block the target holds. */
const blockChanges = (
  current: PageSnapshot,
  target: PageSnapshot,
): readonly Change[] => {
  const now = byId(current);
  return target.blocks.flatMap((block): readonly Change[] => {
    const present = now.get(block.id);
    if (present === undefined) return [{ kind: "add" }];
    if (sameText(fieldsOf(present), fieldsOf(block))) return [];
    const next = { editors: block.editors ?? [], keeper: block.keeper };
    return [{ block: present, handsOn: handsOn(present, next), kind: "set" }];
  });
};

/** The changes a restore makes, each checked as the patch that would make it. */
const restoreChanges = (
  current: PageSnapshot,
  target: PageSnapshot,
): readonly Change[] => {
  const then = byId(target);
  const page =
    current.title !== target.title ||
    current.purpose !== target.purpose ||
    current.state !== target.state ||
    reordered(current, target);
  return [
    ...(page ? [{ kind: "page" } as const] : []),
    ...blockChanges(current, target),
    ...current.blocks
      .filter(({ id }) => !then.has(id))
      .map((block) => ({ block, kind: "archive" }) as const),
  ];
};

/**
 * A Session restores what it could change with a patch, and nothing more. A
 * restore that changes nothing writes no revision for a Session, so it never
 * raises the structure revision under another writer.
 */
export const authorizeRestore = (
  context: ProjectPageStoreContext,
  page: CurrentPage,
  target: PageSnapshot,
): void => {
  if (context.caller.session === undefined) return;
  const changes = restoreChanges(page.snapshot, target);
  if (changes.length === 0)
    throw makeNodeRuntimeError(
      "frame_invalid",
      `The Page ${page.row.pageId} already holds what that revision held; the restore would change nothing.`,
    );
  changes.forEach((change) => {
    requireChange(context, page, change);
  });
};
