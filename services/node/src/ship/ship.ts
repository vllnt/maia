import { MAX_SESSION_DIFF_FILES } from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import type { ShipSnapshot } from "../session/worktree/index.js";
import type { PersistedCommandResult } from "../storage/journal/index.js";

import {
  type CodeHostPull,
  createPull,
  findOpenPull,
  readAuthor,
  readRepository,
  updatePull,
} from "./code-host.js";
import {
  SESSION_SHIP_AGGREGATE,
  type ShipInput,
  type ShipResult,
  type ShipServices,
} from "./contract.js";
import { requireSealed, sealPreview } from "./seal.js";
import type { ShipIdentity } from "./storage/index.js";
import { defaultBody, defaultMessage, titleOf } from "./text.js";

const CONFIRM_METHOD = "session.git.ship.confirm";

type Preview = ShipInput<"session.git.ship.preview">;
type Confirm = ShipInput<"session.git.ship.confirm">;
type Previewed = Extract<
  ShipResult,
  { readonly method: "session.git.ship.preview" }
>;
type Shipped = Extract<ShipResult, { readonly method: typeof CONFIRM_METHOD }>;

/** What a ship reads before it previews or confirms: the worktree, the repository's default branch and the open pull request. */
type Plan = {
  readonly base: string;
  readonly open?: CodeHostPull;
  readonly repository: string;
  readonly snapshot: ShipSnapshot;
};

/** The edits a ship carries, each filled from the Session and the repository when the person left it out. */
type Edits = Pick<Confirm, "body" | "draft" | "message" | "title">;

/** Where a ship lands: the repository, the branch, the base and the open pull request, absent when the ship opens one. */
type Target = NonNullable<Preview["expectedTarget"]>;

const targetSchema = Schema.fromJsonString(
  Schema.Struct({
    base: Schema.String,
    branch: Schema.String,
    pullRequest: Schema.optional(Schema.Int),
    repository: Schema.String,
  }),
);

const targetOf = ({ base, open, repository, snapshot }: Plan): Target => ({
  base: open?.base ?? base,
  branch: snapshot.branch,
  ...(open === undefined ? {} : { pullRequest: open.number }),
  repository,
});

const noRepository = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "The Session's repository has no github.com remote; shipping pushes to one.",
  );

const diverged = (behind: number) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `The code host's branch has ${String(behind)} commit(s) this Session's branch lacks; bring them in, then preview the ship again.`,
  );

const defaultBranch = (branch: string) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `The Session is on ${branch}, the repository's default branch; a ship pushes a branch of its own and opens a pull request from it.`,
  );

const stale = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Session's worktree changed since the ship preview; preview it again.",
    true,
  );

const noMatch = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The ship confirmation no longer matches its preview or has expired.",
  );

const retargeted = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The ship's target changed since it was proposed: its repository, branch, base or pull request; propose it again.",
  );

const nothingToShip = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "Nothing to ship: the worktree has no changes, the code host holds the branch, and the pull request already reads as given.",
  );

const readPlan = Effect.fn("Ship.plan")(function* (
  services: ShipServices,
  sessionId: string,
) {
  const snapshot = yield* services.worktrees.read(sessionId);
  const { behind, branch, repository } = snapshot;
  if (repository === undefined) return yield* Effect.fail(noRepository());
  if (behind > 0) return yield* Effect.fail(diverged(behind));
  const read = yield* readRepository(services.host.rest, repository);
  if (branch === read.defaultBranch)
    return yield* Effect.fail(defaultBranch(branch));
  const open = yield* findOpenPull(services.host.rest, repository, branch);
  return {
    base: read.defaultBranch,
    ...(open._tag === "Some" ? { open: open.value } : {}),
    repository,
    snapshot,
  } satisfies Plan;
});

/** What a preview seals and its confirmation repeats, with the target the Node read. */
const shipDigest = (
  actorId: string,
  input: Omit<Confirm, "inputDigest" | "proof" | "validUntil">,
  plan: Plan,
): string =>
  hash(
    canonicalJson({
      ...targetOf(plan),
      actorId,
      body: input.body,
      commandId: input.commandId,
      draft: input.draft,
      headRevision: input.headRevision,
      message: input.message,
      method: CONFIRM_METHOD,
      sessionId: input.sessionId,
      title: input.title,
      tree: input.tree,
    }),
  );

/**
 * The commit message when the worktree has changes (the Session's title by
 * default), the title (an open pull request's own, else the subject) and the
 * body (an open pull request's own, else the template or the message).
 */
const resolveEdits = Effect.fn("Ship.edits")(function* (
  services: ShipServices,
  input: Preview,
  plan: Plan,
) {
  const { open, snapshot } = plan;
  const sessionTitle = yield* services.store.sessionTitle(input.sessionId);
  const fallback = defaultMessage({
    branch: snapshot.branch,
    ...(sessionTitle === undefined ? {} : { sessionTitle }),
  });
  const commits = snapshot.tree !== snapshot.headTree;
  const message = commits ? { message: input.message ?? fallback } : {};
  const template =
    snapshot.template === undefined ? {} : { template: snapshot.template };
  return {
    body: input.body ?? open?.body ?? defaultBody({ ...message, ...template }),
    draft: input.draft ?? false,
    ...message,
    title: input.title ?? open?.title ?? titleOf(message.message ?? fallback),
  } satisfies Edits;
});

/** A ship that would commit nothing, push nothing and leave the open pull request as it reads. */
const isNoop = ({ open, snapshot }: Plan, edits: Edits): boolean =>
  edits.message === undefined &&
  snapshot.ahead === 0 &&
  open?.title === edits.title &&
  open.body === edits.body;

const sum = (snapshot: ShipSnapshot, key: "deletions" | "insertions") =>
  snapshot.files.reduce((total, file) => total + (file[key] ?? 0), 0);

/** The preview's read of the worktree and the code host, besides what it seals. */
const previewFacts = ({ base, open, repository, snapshot }: Plan) => ({
  branch: snapshot.branch,
  deletions: sum(snapshot, "deletions"),
  files: snapshot.files.slice(0, MAX_SESSION_DIFF_FILES),
  insertions: sum(snapshot, "insertions"),
  method: "session.git.ship.preview" as const,
  pullRequest:
    open === undefined
      ? { action: "create" as const, base }
      : {
          action: "update" as const,
          base: open.base,
          number: open.number,
          url: open.url,
        },
  push: {
    branch: snapshot.branch,
    commits: snapshot.ahead + (snapshot.tree === snapshot.headTree ? 0 : 1),
    repository,
  },
  totalFiles: snapshot.files.length,
});

/** A Session's proposal pins the head, the tree and the target it saw; the person confirms that or nothing. */
const requireExpected = (plan: Plan, input: Preview) => {
  const { snapshot } = plan;
  if (
    (input.expectedHeadRevision ?? snapshot.headRevision) !==
      snapshot.headRevision ||
    (input.expectedTree ?? snapshot.tree) !== snapshot.tree
  )
    return Effect.fail(stale());
  return input.expectedTarget === undefined ||
    canonicalJson(input.expectedTarget) === canonicalJson(targetOf(plan))
    ? Effect.void
    : Effect.fail(retargeted());
};

/**
 * The plan still lands where the claim does. A pull request open on the
 * branch when the claim opens one is the one an earlier attempt opened
 * before a dropped connection hid its answer.
 */
const requireTarget = (plan: Plan, claimed: Target, retry: boolean) => {
  const live = targetOf(plan);
  const same =
    live.repository === claimed.repository &&
    live.branch === claimed.branch &&
    live.base === claimed.base &&
    (live.pullRequest === claimed.pullRequest ||
      (retry && claimed.pullRequest === undefined));
  return same ? Effect.void : Effect.fail(retargeted());
};

/** The commit a preview shows when the worktree has changes: its message and the signed-in account as author. */
const commitOf = (services: ShipServices, { message }: Edits) =>
  message === undefined
    ? Effect.succeed({})
    : readAuthor(services.host.rest).pipe(
        Effect.map((author) => ({ commit: { author, message } })),
      );

/**
 * What a confirmation would commit, push and open or update, read from the
 * worktree and the code host without changing either.
 */
export const previewShip = Effect.fn("Ship.preview")(function* (
  services: ShipServices,
  actorId: string,
  input: Preview,
) {
  const plan = yield* readPlan(services, input.sessionId);
  yield* requireExpected(plan, input);
  const edits = yield* resolveEdits(services, input, plan);
  if (isNoop(plan, edits)) return yield* Effect.fail(nothingToShip());
  const sealed = {
    ...edits,
    commandId: input.commandId,
    headRevision: plan.snapshot.headRevision,
    sessionId: input.sessionId,
    tree: plan.snapshot.tree,
  };
  return {
    ...sealed,
    ...previewFacts(plan),
    ...(yield* commitOf(services, edits)),
    ...(yield* sealPreview(
      services.store.previewProofs,
      shipDigest(actorId, sealed, plan),
    )),
  } satisfies Previewed;
});

/** The command's identity: the whole confirmation, so a replay with any field edited is other input. */
const identityOf = (actorId: string, input: Confirm): ShipIdentity => ({
  actorId,
  commandId: input.commandId,
  method: CONFIRM_METHOD,
  requestDigest: hash(
    canonicalJson(["maia.session-ship/command/v2", actorId, input]),
  ),
});

const storedSchema = Schema.fromJsonString(
  Schema.Struct({
    branch: Schema.String,
    committed: Schema.Boolean,
    pullRequest: Schema.Struct({
      action: Schema.Literals(["created", "updated"]),
      number: Schema.Int,
      url: Schema.String,
    }),
    repository: Schema.String,
    revision: Schema.String,
  }),
);
type Stored = typeof storedSchema.Type;

/** The answer from the receipt alone, the first or a replay. */
const resultOf = (
  input: Confirm,
  persisted: PersistedCommandResult,
): Shipped => ({
  ...Schema.decodeUnknownSync(storedSchema)(persisted.resultJson),
  commandId: input.commandId,
  delivery: persisted.duplicate ? "duplicate" : "new",
  method: CONFIRM_METHOD,
  receipt: commandReceiptFromPersisted(input.commandId, persisted),
  sessionId: input.sessionId,
});

/**
 * Links the shipped pull request to the Session under a command ID derived
 * from the ship's, so a retry answers the same link; the ship stands when
 * the link fails.
 */
const linked = (
  services: ShipServices,
  actorId: string,
  shipped: Shipped,
): Effect.Effect<Shipped> =>
  services.link === undefined
    ? Effect.succeed(shipped)
    : services
        .link({
          actorId,
          commandId: `${shipped.commandId}.link`,
          number: shipped.pullRequest.number,
          repository: shipped.repository,
          sessionId: shipped.sessionId,
        })
        .pipe(
          Effect.map(
            Option.match({
              onNone: () => shipped,
              onSome: (linkId) => ({ ...shipped, linkId }),
            }),
          ),
        );

/**
 * Whether an earlier attempt of this confirmation already made its commit:
 * the worktree still holds the previewed head and tree, or HEAD is a commit
 * of the previewed tree on the previewed head, which a retry finishes
 * instead of committing twice. Anything else changed since the preview.
 */
const committedEarlier = ({ snapshot }: Plan, input: Confirm) => {
  if (
    snapshot.headRevision === input.headRevision &&
    snapshot.tree === input.tree
  )
    return Effect.succeed(false);
  return input.message !== undefined &&
    snapshot.parentRevision === input.headRevision &&
    snapshot.headTree === input.tree &&
    snapshot.tree === input.tree
    ? Effect.succeed(true)
    : Effect.fail(stale());
};

/** The commit the push sends: a new commit of the previewed tree while the confirmation still owes one, else HEAD. */
const commitIfOwed = Effect.fn("Ship.commit")(function* (
  services: ShipServices,
  input: Confirm,
  plan: Plan,
) {
  const earlier = yield* committedEarlier(plan, input);
  if (input.message === undefined || earlier)
    return { committed: earlier, revision: plan.snapshot.headRevision };
  const revision = yield* services.worktrees.commit({
    author: yield* readAuthor(services.host.rest),
    headRevision: input.headRevision,
    message: input.message,
    sessionId: input.sessionId,
    tree: input.tree,
  });
  return { committed: true, revision };
});

/** Pushes the branch unless the code host already holds the commit. */
const pushIfOwed = (
  services: ShipServices,
  { repository, snapshot }: Plan,
  revision: string,
) =>
  snapshot.remoteRevision === revision
    ? Effect.void
    : services.host.pushAccess.pipe(
        Effect.flatMap((network) =>
          services.worktrees.push({
            network,
            remote: snapshot.remote,
            repository,
            revision,
            sessionId: snapshot.sessionId,
          }),
        ),
      );

/**
 * Opens the pull request onto the claimed base, or updates the open one when
 * its title or body differs. One an earlier attempt opened still reads as
 * created.
 */
const publishPull = (
  services: ShipServices,
  { open, repository, snapshot }: Plan,
  ship: { readonly input: Confirm; readonly target: Target },
) => {
  const { input, target } = ship;
  const action =
    target.pullRequest === undefined
      ? ("created" as const)
      : ("updated" as const);
  if (open === undefined)
    return createPull(services.host.rest, repository, {
      base: target.base,
      body: input.body,
      branch: snapshot.branch,
      draft: input.draft,
      title: input.title,
    }).pipe(Effect.map((pull) => ({ action, pull })));
  const same = open.title === input.title && open.body === input.body;
  return (
    same
      ? Effect.succeed(open)
      : updatePull(services.host.rest, repository, {
          body: input.body,
          number: open.number,
          title: input.title,
        })
  ).pipe(Effect.map((pull) => ({ action, pull })));
};

/** The receipt and a `pr.shipped` event, once the code host holds the ship. */
const recordShip = (
  services: ShipServices,
  identity: ShipIdentity,
  shipped: { readonly sessionId: string; readonly stored: Stored },
) => {
  const { sessionId, stored } = shipped;
  return services.store.record({
    ...identity,
    aggregateType: SESSION_SHIP_AGGREGATE,
    eventPayloadJson: JSON.stringify({
      action: stored.pullRequest.action,
      committed: stored.committed,
      number: stored.pullRequest.number,
      repository: stored.repository,
      revision: stored.revision,
      sessionId,
    }),
    eventType: "pr.shipped",
    resultJson: JSON.stringify(stored),
    targetId: sessionId,
    targetType: "session",
  });
};

/** Commits, pushes and publishes the pull request; a retry skips each step it finds done. */
const publish = Effect.fn("Ship.publish")(function* (
  services: ShipServices,
  plan: Plan,
  ship: { readonly input: Confirm; readonly target: Target },
) {
  const { input } = ship;
  const { committed, revision } = yield* commitIfOwed(services, input, plan);
  yield* pushIfOwed(services, plan, revision);
  const { action, pull } = yield* publishPull(services, plan, ship);
  return {
    branch: plan.snapshot.branch,
    committed,
    pullRequest: { action, number: pull.number, url: pull.url },
    repository: plan.repository,
    revision,
  } satisfies Stored;
});

/**
 * Claims the command for this confirmation: the first attempt needs the
 * sealed preview and its digest over the plan read now; a retry needs the
 * target its claim holds.
 */
const claimShip = Effect.fn("Ship.claim")(function* (
  services: ShipServices,
  actorId: string,
  command: { readonly identity: ShipIdentity; readonly input: Confirm },
) {
  const { identity, input } = command;
  const earlier = yield* services.store.findClaim(identity);
  if (earlier === undefined)
    yield* requireSealed(services.store.previewProofs, input, noMatch);
  const plan = yield* readPlan(services, input.sessionId);
  if (
    earlier === undefined &&
    input.inputDigest !== shipDigest(actorId, input, plan)
  )
    return yield* Effect.fail(noMatch());
  const claim = yield* services.store.claim({
    identity,
    targetId: input.sessionId,
    targetJson: canonicalJson(targetOf(plan)),
    targetType: "session",
  });
  const target = Schema.decodeUnknownSync(targetSchema)(claim.targetJson);
  yield* requireTarget(plan, target, claim.retry);
  return { plan, target };
});

/**
 * Ships once a person confirmed the preview this Node minted, within its
 * expiry, for the same worktree and target: commits the previewed tree
 * (compare-and-set on the branch), pushes the branch, opens or updates the
 * pull request, journals the receipt and links the pull request to the
 * Session. The confirmation claims its command before the code host sees a
 * write, so a second one waits its turn and a retry after a partial attempt
 * finishes the steps still owed against the claimed target. A command ID
 * already used answers its first receipt.
 */
export const confirmShip = Effect.fn("Ship.confirm")(function* (
  services: ShipServices,
  actorId: string,
  input: Confirm,
) {
  const identity = identityOf(actorId, input);
  const existing = yield* services.store.findReceipt(identity);
  if (existing !== undefined)
    return yield* linked(services, actorId, resultOf(input, existing));
  const { plan, target } = yield* claimShip(services, actorId, {
    identity,
    input,
  });
  const stored = yield* publish(services, plan, { input, target });
  const persisted = yield* recordShip(services, identity, {
    sessionId: input.sessionId,
    stored,
  });
  return yield* linked(services, actorId, resultOf(input, persisted));
}, Effect.scoped);
