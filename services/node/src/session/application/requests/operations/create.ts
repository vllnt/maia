import { MANAGER_EXISTS_ERROR_CODE } from "@maiaos/protocol";
import { Effect, Option } from "effect";

import type { NodeRuntimeError } from "../../../../runtime/errors/index.js";
import { createsWritingSession } from "../../../../session-guard/index.js";
import type { NodeDatabaseOperations } from "../../../../storage/database/operations/index.js";
import {
  hostAuthorityDeniedToSessions,
  hostAuthorityWiderForChildren,
  requireHostAuthorityEnabled,
} from "../../../host-authority/index.js";
import {
  claimsManagerSlot,
  type CreateSessionWorktree,
} from "../../../storage/index.js";
import { sessionCreateRequestDigest } from "../../../storage/record/index.js";
import { decodePersistedSessionCreation } from "../../persisted-result/index.js";

import {
  LOCAL_USER_ACTOR_ID,
  OPERATOR_CREATOR,
  requireWorktrees,
  type SessionCreator,
  type SessionRequest,
  type SessionRequestServices,
} from "./contract.js";
import { checkedCreation, type CreateParameters } from "./create-checks.js";

/** A coding Session first gets its own worktree Workspace from the Node, receipted to its creator. */
const codingWorktree = (
  services: SessionRequestServices,
  parameters: CreateParameters & {
    readonly worktree: { readonly baseRef: string };
  },
  actorId: string,
) =>
  requireWorktrees(services).pipe(
    Effect.flatMap((worktrees) => worktrees.create(parameters, actorId)),
  );

/**
 * Refuses a manager create that finds its slot taken before it provisions a
 * checkout, whether it names the orchestrator role or takes it by default.
 * The create transaction repeats the check, so a racing create finds the
 * slot taken there.
 */
const requireFreeManagerSlot = (
  services: SessionRequestServices,
  input: Pick<
    Parameters<NodeDatabaseOperations["createSession"]>[0],
    "actorId" | "delegation" | "parameters" | "parentSessionId"
  >,
) =>
  input.parameters.worktree === undefined || !claimsManagerSlot(input)
    ? Effect.void
    : services.database.checkManagerAdmission({
        ...(input.parameters.labels === undefined
          ? {}
          : { labels: input.parameters.labels }),
        role: "orchestrator",
        workspaceId: input.parameters.workspaceId,
      });

/** Discard an unowned checkout after any failed create transaction. */
const discardRefusedWorktree =
  (
    services: SessionRequestServices,
    worktree: CreateSessionWorktree | undefined,
  ) =>
  <TResult>(
    create: Effect.Effect<TResult, NodeRuntimeError>,
  ): Effect.Effect<TResult, NodeRuntimeError> =>
    create.pipe(
      Effect.tapError(() =>
        worktree !== undefined && services.worktrees !== undefined
          ? services.worktrees.discard(worktree.workspaceId)
          : Effect.void,
      ),
    );

type CreationReceipt = Exclude<
  Effect.Success<ReturnType<typeof receiptedCreation>>,
  undefined
>;

type Replay = Effect.Effect<Option.Option<CreationReceipt>, NodeRuntimeError>;

/**
 * A taken slot refuses a manager create unless this same command already
 * created the Session: two identical creates can both miss the first receipt
 * lookup, and the loser replays the winner's receipt.
 */
const replayOrRefuse = (replay: Replay) => (error: NodeRuntimeError) =>
  error.code === MANAGER_EXISTS_ERROR_CODE
    ? Effect.flatMap(replay, (receipted) =>
        Option.isNone(receipted)
          ? Effect.fail(error)
          : Effect.succeed(receipted),
      )
    : Effect.fail(error);

type CreateInput = Omit<
  Parameters<NodeDatabaseOperations["createSession"]>[0],
  "worktree"
>;

/** The coding worktree the create asks for, provisioned now; none for a Session without one. */
const requestedWorktree = (
  services: SessionRequestServices,
  input: CreateInput,
): Effect.Effect<Option.Option<CreateSessionWorktree>, NodeRuntimeError> => {
  const { worktree: requested } = input.parameters;
  return requested === undefined
    ? Effect.succeed(Option.none())
    : codingWorktree(
        services,
        { ...input.parameters, worktree: requested },
        input.actorId,
      ).pipe(Effect.map(Option.some));
};

/** Creates the Session in its provisioned checkout. */
const createProvisioned = Effect.fn("Session.createProvisioned")(function* (
  services: SessionRequestServices,
  input: CreateInput,
) {
  const worktree = Option.getOrUndefined(
    yield* requestedWorktree(services, input),
  );
  return yield* services.database
    .createSession({
      ...input,
      ...(worktree === undefined ? {} : { worktree }),
    })
    .pipe(discardRefusedWorktree(services, worktree));
});

/** The Session, created after the coding worktree its caller asks for. */
const createWithWorktree = Effect.fn("Session.createWithWorktree")(function* (
  services: SessionRequestServices,
  input: CreateInput,
  replay: Replay,
) {
  const slot = yield* requireFreeManagerSlot(services, input).pipe(
    Effect.as(Option.none<CreationReceipt>()),
    Effect.catch(replayOrRefuse(replay)),
  );
  return Option.isSome(slot)
    ? slot.value
    : yield* createProvisioned(services, input);
});

type CreationCommand = {
  readonly creator: SessionCreator;
  readonly requestDigest: string;
};

/** What an earlier attempt of this create command receipted, when one did. */
export const receiptedCreation = Effect.fn("Session.receiptedCreation")(
  function* (
    services: SessionRequestServices,
    request: Extract<SessionRequest, { readonly method: "session.create" }>,
    command: CreationCommand,
  ) {
    const { commandId } = request.parameters;
    const existing = yield* services.database.findCommand({
      actorId: command.creator.actorId,
      commandId,
      method: request.method,
      requestDigest: command.requestDigest,
    });
    return existing === undefined
      ? undefined
      : yield* decodePersistedSessionCreation(commandId, existing);
  },
);

type ChildCreation = CreationCommand & {
  readonly create: ReturnType<typeof createWithWorktree>;
  readonly parentSessionId: string;
};

/**
 * A child's worktree is work its guards may still refuse. Under its parent's
 * lock, a racing duplicate takes the receipt, then the caps and guards decide
 * in the order the create transaction checks them. A worker, the narrowest
 * role, stands in for a child that names none: the transaction picks its role.
 */
const createChild = Effect.fn("Session.createChild")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
  child: ChildCreation,
) {
  const receipted = yield* receiptedCreation(services, request, child);
  if (receipted !== undefined) return receipted;
  yield* services.database.checkSessionChildCaps(child.parentSessionId);
  yield* services.database.checkChildAdmission({
    parentSessionId: child.parentSessionId,
    role: request.parameters.role ?? "worker",
    workspaceId: request.parameters.workspaceId,
    writes: createsWritingSession(request.parameters),
  });
  return yield* child.create;
});

/** What the create needs beyond the caller's parameters: who creates it and which digest it answers. */
const createInputOf = (
  command: CreationCommand,
  checked: Omit<CreateInput, "requestDigest" | keyof SessionCreator>,
): CreateInput => ({
  ...checked,
  ...command.creator,
  requestDigest: command.requestDigest,
});

const persistSessionCreation = Effect.fn("Session.persistCreation")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
  command: CreationCommand,
) {
  yield* services.headroom ?? Effect.void;
  const { parameters } = request;
  const create = createWithWorktree(
    services,
    createInputOf(command, yield* checkedCreation(services, parameters)),
    receiptedCreation(services, request, command).pipe(
      Effect.map(Option.fromNullishOr),
    ),
  );
  const { parentSessionId } = command.creator;
  if (parentSessionId === undefined || parameters.worktree === undefined)
    return yield* create;
  return yield* services.database.serializeChildCreation(
    parentSessionId,
    createChild(services, request, { ...command, create, parentSessionId }),
  );
});

/** A create's digest names the parent it stamps or delegates under, so a retry under another parent is a conflict. */
export const creationDigest = (
  parameters: CreateParameters,
  creator: SessionCreator,
): string =>
  sessionCreateRequestDigest(
    parameters,
    creator.parentSessionId ?? creator.delegation?.parentSessionId,
  );

export const createSessionRequest = Effect.fn("Session.create")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.create" }>,
  creator: SessionCreator = OPERATOR_CREATOR,
) {
  if (
    creator.parentSessionId !== undefined &&
    (request.parameters.hostAuthority === true ||
      request.parameters.permission !== undefined)
  )
    return yield* Effect.fail(hostAuthorityWiderForChildren());
  if (request.parameters.hostAuthority === true) {
    if (creator.actorId !== LOCAL_USER_ACTOR_ID)
      return yield* Effect.fail(hostAuthorityDeniedToSessions());
    yield* requireHostAuthorityEnabled(services.hostAuthority);
  }
  const requestDigest = creationDigest(request.parameters, creator);
  const receipted = yield* receiptedCreation(services, request, {
    creator,
    requestDigest,
  });
  if (receipted !== undefined) return receipted;
  return yield* persistSessionCreation(services, request, {
    creator,
    requestDigest,
  });
});
