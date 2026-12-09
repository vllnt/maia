import { MAX_SESSION_DIFF_FILES } from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { ShipSnapshot } from "../session/worktree/index.js";
import type { PersistedCommandResult } from "../storage/journal/index.js";

import { claimedBy, claimOf, decodeClaimed, underClaim } from "./claim.js";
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
import type { ShipClaim, ShipIdentity } from "./storage/index.js";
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

const otherCommand = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier holds another ship: its Session, texts or pinned head differ.",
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

/** A ship command as its claim holds it: the confirmation without the preview's seal. */
const commandSchema = Schema.fromJsonString(
  Schema.Struct({
    body: Schema.String,
    commandId: Schema.String,
    draft: Schema.Boolean,
    headRevision: Schema.String,
    message: Schema.optional(Schema.String),
    sessionId: Schema.String,
    title: Schema.String,
    tree: Schema.String,
  }),
);

/** The command a new preview seals: the worktree's head and tree, with the person's edits. */
const previewedCommand = Effect.fn("Ship.command")(function* (
  services: ShipServices,
  input: Preview,
  plan: Plan,
) {
  yield* requireExpected(plan, input);
  const edits = yield* resolveEdits(services, input, plan);
  if (isNoop(plan, edits)) return yield* Effect.fail(nothingToShip());
  return {
    ...edits,
    commandId: input.commandId,
    headRevision: plan.snapshot.headRevision,
    sessionId: input.sessionId,
    tree: plan.snapshot.tree,
  };
});

/** Each field the preview names equals the claimed command's: a claimed command previews as claimed or not at all. */
const sameAsClaimed = (
  input: Preview,
  command: typeof commandSchema.Type,
  target: Target,
): boolean =>
  input.sessionId === command.sessionId &&
  (input.body ?? command.body) === command.body &&
  (input.draft ?? command.draft) === command.draft &&
  (input.message ?? command.message) === command.message &&
  (input.title ?? command.title) === command.title &&
  (input.expectedHeadRevision ?? command.headRevision) ===
    command.headRevision &&
  (input.expectedTree ?? command.tree) === command.tree &&
  (input.expectedTarget === undefined ||
    canonicalJson(input.expectedTarget) === canonicalJson(target));

/** The command a claim holds, for this Session and these edits, landing where the plan reads now. */
const claimedCommand = Effect.fn("Ship.claimed")(function* (
  claim: ShipClaim,
  input: Preview,
  plan: Plan,
) {
  const command = yield* decodeClaimed(commandSchema, claim.inputJson);
  const target = yield* decodeClaimed(targetSchema, claim.targetJson);
  if (!sameAsClaimed(input, command, target))
    return yield* Effect.fail(otherCommand());
  yield* requireTarget(plan, target, true);
  return command;
});

/** The command a preview seals: the one this person claimed, else a new one over the plan. */
const sealedCommand = Effect.fn("Ship.sealed")(function* (
  services: ShipServices,
  actorId: string,
  read: { readonly input: Preview; readonly plan: Plan },
) {
  const { input, plan } = read;
  const claim = yield* claimedBy(services, {
    actorId,
    commandId: input.commandId,
    method: CONFIRM_METHOD,
  });
  return claim === undefined
    ? yield* previewedCommand(services, input, plan)
    : yield* claimedCommand(claim, input, plan);
});

/**
 * What a confirmation would commit, push and open or update, read from the
 * worktree and the code host without changing either. A ship this person
 * claimed previews as claimed, so a retry after a failed attempt confirms
 * the same command with a fresh seal.
 */
export const previewShip = Effect.fn("Ship.preview")(function* (
  services: ShipServices,
  actorId: string,
  input: Preview,
) {
  const plan = yield* readPlan(services, input.sessionId);
  const sealed = yield* sealedCommand(services, actorId, { input, plan });
  const { body, draft, message, title } = sealed;
  const edits = {
    body,
    draft,
    ...(message === undefined ? {} : { message }),
    title,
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

/** What the person confirmed, without the preview's seal: a new preview of the same command confirms the same command. */
const commandOf = (input: Confirm): typeof commandSchema.Type => ({
  body: input.body,
  commandId: input.commandId,
  draft: input.draft,
  headRevision: input.headRevision,
  ...(input.message === undefined ? {} : { message: input.message }),
  sessionId: input.sessionId,
  title: input.title,
  tree: input.tree,
});

/** The command's identity, so a replay with any field edited is other input. */
const identityOf = (actorId: string, input: Confirm): ShipIdentity => ({
  actorId,
  commandId: input.commandId,
  method: CONFIRM_METHOD,
  requestDigest: hash(
    canonicalJson(["maia.session-ship/command/v3", actorId, commandOf(input)]),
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
 * Whether the confirmation still owes its commit. The worktree holds the
 * previewed head and tree, or, on a claimed retry, HEAD is the commit of
 * the previewed tree on the previewed head an earlier attempt made.
 * Anything else changed since the preview, a commit someone else made
 * included.
 */
const commitOwed = (
  { snapshot }: Plan,
  input: Confirm,
  claimed: boolean,
): Effect.Effect<boolean, NodeRuntimeError> => {
  if (
    snapshot.headRevision === input.headRevision &&
    snapshot.tree === input.tree
  )
    return Effect.succeed(input.message !== undefined);
  return claimed &&
    input.message !== undefined &&
    snapshot.parentRevision === input.headRevision &&
    snapshot.headTree === input.tree &&
    snapshot.tree === input.tree
    ? Effect.succeed(false)
    : Effect.fail(stale());
};

/** The writes the code host and the worktree still owe: the commit, and the push unless the code host holds HEAD already. */
const owedWrites = (plan: Plan, input: Confirm, claimed: boolean) =>
  commitOwed(plan, input, claimed).pipe(
    Effect.map((commit) => ({
      commit,
      push:
        commit || plan.snapshot.remoteRevision !== plan.snapshot.headRevision,
    })),
  );

/** Pushes the branch's commit to the code host with the push credential. */
const pushBranch = (
  services: ShipServices,
  { repository, snapshot }: Plan,
  push: {
    readonly landed: Effect.Effect<void>;
    readonly network: Effect.Success<ShipServices["host"]["pushAccess"]>;
    readonly revision: string;
  },
) =>
  services.worktrees.push({
    ...push,
    remote: snapshot.remote,
    repository,
    sessionId: snapshot.sessionId,
  });

/** Commits the previewed tree when the confirmation owes it, marking the claim `landed` once the branch holds it; else the head stays. */
const commitTree = (
  services: ShipServices,
  plan: Plan,
  ship: {
    readonly author?: Effect.Success<ReturnType<typeof readAuthor>>;
    readonly input: Confirm;
    readonly landed: Effect.Effect<void>;
  },
) => {
  const { author, input, landed } = ship;
  return author === undefined || input.message === undefined
    ? Effect.succeed(plan.snapshot.headRevision)
    : services.worktrees.commit({
        author,
        headRevision: input.headRevision,
        landed,
        message: input.message,
        sessionId: input.sessionId,
        tree: input.tree,
      });
};

/**
 * Commits the previewed tree while the confirmation owes it and pushes the
 * branch while the code host lacks it. It reads the push credential and
 * the author before `start` marks the first write, so a signed-out `gh`
 * fails before any write. The Git adapter marks the claim `landed` as
 * soon as a commit or a push took effect, so any later failure keeps it.
 */
const commitAndPush = Effect.fn("Ship.commitAndPush")(function* (
  services: ShipServices,
  plan: Plan,
  ship: {
    readonly input: Confirm;
    readonly landed: Effect.Effect<void>;
    readonly start: Effect.Effect<void>;
  },
) {
  const { input, landed, start } = ship;
  const owed = yield* owedWrites(plan, input, true);
  const network = owed.push ? yield* services.host.pushAccess : undefined;
  const author = owed.commit
    ? yield* readAuthor(services.host.rest)
    : undefined;
  yield* start;
  const revision = yield* commitTree(services, plan, {
    ...(author === undefined ? {} : { author }),
    input,
    landed,
  });
  if (network !== undefined)
    yield* pushBranch(services, plan, { landed, network, revision });
  return revision;
});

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

/** The receipt's record of the ship once the code host holds it. */
const storedOf = (
  plan: Plan,
  input: Confirm,
  shipped: {
    readonly action: Stored["pullRequest"]["action"];
    readonly pull: CodeHostPull;
    readonly revision: string;
  },
): Stored => ({
  branch: plan.snapshot.branch,
  committed: input.message !== undefined,
  pullRequest: {
    action: shipped.action,
    number: shipped.pull.number,
    url: shipped.pull.url,
  },
  repository: plan.repository,
  revision: shipped.revision,
});

/**
 * A ship an earlier attempt of this command landed whole before a dropped
 * connection hid its answer: the commit and the push done and the pull
 * request open as confirmed. Its claim must still hold the target the plan
 * reads now.
 */
const landedEarlier = Effect.fn("Ship.landed")(function* (
  claim: ShipClaim | undefined,
  input: Confirm,
  plan: Plan,
) {
  if (claim === undefined) return;
  const target = Schema.decodeUnknownSync(targetSchema)(claim.targetJson);
  yield* requireTarget(plan, target, true);
  const owed = yield* owedWrites(plan, input, true);
  const { open, snapshot } = plan;
  return owed.commit ||
    owed.push ||
    open?.title !== input.title ||
    open.body !== input.body
    ? undefined
    : storedOf(plan, input, {
        action: target.pullRequest === undefined ? "created" : "updated",
        pull: open,
        revision: snapshot.headRevision,
      });
});

/** The sealed preview, unexpired, over the plan read now, with the commits it may still owe. */
const requireConfirmed = Effect.fn("Ship.confirmed")(function* (
  services: ShipServices,
  actorId: string,
  read: {
    readonly claim?: ShipClaim;
    readonly input: Confirm;
    readonly plan: Plan;
  },
) {
  const { claim, input, plan } = read;
  yield* requireSealed(services.store.previewProofs, input, noMatch);
  if (input.inputDigest !== shipDigest(actorId, input, plan))
    return yield* Effect.fail(noMatch());
  yield* owedWrites(plan, input, claim !== undefined);
});

/**
 * Commits, pushes and publishes the pull request under the command's
 * claim, written first when this is the command's first attempt; a retry
 * skips each step it finds done.
 */
const publish = Effect.fn("Ship.publish")(function* (
  services: ShipServices,
  command: { readonly identity: ShipIdentity; readonly input: Confirm },
  read: { readonly claim?: ShipClaim; readonly plan: Plan },
) {
  const { identity, input } = command;
  const { claim, plan } = read;
  const targetJson = claim?.targetJson ?? canonicalJson(targetOf(plan));
  if (claim === undefined)
    yield* services.store.claim({
      identity,
      inputJson: canonicalJson(commandOf(input)),
      targetJson,
    });
  const target = Schema.decodeUnknownSync(targetSchema)(targetJson);
  const held = { commandId: input.commandId, landed: claim !== undefined };
  return yield* underClaim(services, held, (marks) =>
    commitAndPush(services, plan, { ...marks, input }).pipe(
      Effect.flatMap((revision) =>
        publishPull(services, plan, { input, target }).pipe(
          Effect.map((published) =>
            storedOf(plan, input, { ...published, revision }),
          ),
        ),
      ),
    ),
  );
});

/**
 * The ship this command owes: the one an earlier attempt landed whole,
 * else the steps still owed, which need the sealed preview of this command.
 */
const shipOnce = Effect.fn("Ship.once")(function* (
  services: ShipServices,
  actorId: string,
  command: { readonly identity: ShipIdentity; readonly input: Confirm },
) {
  const { identity, input } = command;
  const claim = yield* claimOf(services, identity);
  const plan = yield* readPlan(services, input.sessionId);
  const earlier = yield* landedEarlier(claim, input, plan);
  if (earlier !== undefined) return earlier;
  const read = { ...(claim === undefined ? {} : { claim }), plan };
  yield* requireConfirmed(services, actorId, { ...read, input });
  return yield* publish(services, command, read);
});

/**
 * Ships once a person confirmed the preview this Node minted, within its
 * expiry, for the same worktree and target: commits the previewed tree
 * (compare-and-set on the branch), pushes the branch, opens or updates the
 * pull request, journals the receipt and links the pull request to the
 * Session. The confirmation holds its command from the first read to the
 * receipt, so a second one waits its turn, and claims it before the first
 * write. A retry records a ship an earlier attempt landed against the
 * claimed target; any other write needs a sealed preview. A command ID
 * already used answers its first receipt.
 */
export const confirmShip = Effect.fn("Ship.confirm")(function* (
  services: ShipServices,
  actorId: string,
  input: Confirm,
) {
  const identity = identityOf(actorId, input);
  yield* services.store.hold(input.commandId);
  const existing = yield* services.store.findReceipt(identity);
  if (existing !== undefined)
    return yield* linked(services, actorId, resultOf(input, existing));
  const stored = yield* shipOnce(services, actorId, { identity, input });
  const persisted = yield* recordShip(services, identity, {
    sessionId: input.sessionId,
    stored,
  });
  return yield* linked(services, actorId, resultOf(input, persisted));
}, Effect.scoped);
