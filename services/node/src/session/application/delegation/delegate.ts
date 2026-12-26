import type {
  LocalNodeRequestPayload,
  Session,
  SessionShowResult,
} from "@maiaos/protocol";
import {
  SESSION_SPAWN_WIDER_ERROR_CODE,
  sessionGrantWithin,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";

import { canonicalJson, hash } from "../../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { HostAuthoritySetting } from "../../host-authority/index.js";
import {
  requireHostAuthorityEnabled,
  requireHostAuthorityExecutor,
} from "../../host-authority/index.js";
import type { SpawnClaim } from "../../spawn-caps/index.js";

/** What a Session holds beyond the sandbox, the pair the protocol compares. */
type SessionGrant = Parameters<typeof sessionGrantWithin>[0];

type SpawnConfirmation = Extract<
  LocalNodeRequestPayload,
  { readonly method: "session.spawn.confirm" }
>["parameters"];

type SpawnChild = Omit<
  SpawnConfirmation,
  "expectedRevision" | "inputDigest" | "proof" | "validUntil"
>;

/** What the delegation checks read: a Session by ID, the spawn caps, and the Node's host-authority switch. */
export type DelegationServices = {
  readonly database: {
    readonly checkSpawnCaps: (
      claim: SpawnClaim,
    ) => Effect.Effect<void, NodeRuntimeError>;
    readonly showSession: (
      sessionId: string,
    ) => Effect.Effect<SessionShowResult, NodeRuntimeError>;
  };
  readonly hostAuthority?: HostAuthoritySetting;
};

/** A Session in one of these states is over, as the child admission guard reads it (`session-guard`). */
const ENDED_STATES: ReadonlySet<string> = new Set(["failed", "stopped"]);

/** What a spawn preview binds: the operation, the actor, the command, the child, its account, its grant, the parent grant it may not exceed and the parent's depth, role and children it claimed. An unnamed account adds nothing to the digest; an unnamed permission mode is the empty text, which no mode is. */
export const spawnDigest = (
  actorId: string,
  input: SpawnChild & Pick<SpawnConfirmation, "expectedRevision">,
): string =>
  hash(
    canonicalJson({
      actorId,
      commandId: input.commandId,
      ...(input.connectionId === undefined
        ? {}
        : { connectionId: input.connectionId }),
      executor: input.executor,
      expectedRevision: input.expectedRevision,
      hostAuthority: input.hostAuthority === true,
      method: "session.spawn.confirm",
      parent: {
        children: input.parent.children,
        depth: input.parent.depth,
        hostAuthority: input.parent.hostAuthority === true,
        permission: input.parent.permission ?? "",
        role: input.parent.role,
        sessionId: input.parent.sessionId,
      },
      permission: input.permission ?? "",
      workspaceId: input.workspaceId,
    }),
  );

/** The create a confirmed spawn sends: the child's executor, account and grant in the Workspace on this Node, nothing the parent chose beyond them. */
export const spawnCreateRequest = (input: SpawnChild) => ({
  method: "session.create" as const,
  parameters: {
    commandId: input.commandId,
    ...(input.connectionId === undefined
      ? {}
      : { connectionId: input.connectionId }),
    executor: input.executor,
    expectedRevision: "0" as const,
    workspaceId: input.workspaceId,
    ...(input.hostAuthority === true ? { hostAuthority: true as const } : {}),
    ...(input.permission === undefined ? {} : { permission: input.permission }),
  },
});

/** What the request claims of the parent for the spawn caps. */
const spawnClaim = ({ parent }: SpawnChild): SpawnClaim => ({
  children: parent.children,
  depth: parent.depth,
  role: parent.role,
  sessionId: parent.sessionId,
});

/** The parent link, the grant ceiling and the caps claim a created child records. */
export const spawnDelegation = (input: SpawnChild) => ({
  boundHostAuthority: input.parent.hostAuthority === true,
  ...(input.parent.permission === undefined
    ? {}
    : { boundPermission: input.parent.permission }),
  claim: spawnClaim(input),
  parentSessionId: input.parent.sessionId,
});

const recordedGrant = (session: Session): SessionGrant => ({
  hostAuthority: session.containment === "none",
  ...(session.permission === undefined
    ? {}
    : { permission: session.permission }),
});

const carriedGrant = (parent: SpawnChild["parent"]): SessionGrant => ({
  hostAuthority: parent.hostAuthority === true,
  ...(parent.permission === undefined ? {} : { permission: parent.permission }),
});

const sameGrant = (left: SessionGrant, right: SessionGrant): boolean =>
  left.hostAuthority === right.hostAuthority &&
  left.permission === right.permission;

/**
 * The grant the child may not exceed. A parent this Node holds answers with its
 * own record, never the caller's claim: the claim must equal the record, and
 * the parent must not have ended. This Node cannot read a parent on another
 * Node, so the grant its caller read from the parent's own Node stands.
 */
const parentCeiling = Effect.fn("Session.delegationCeiling")(function* (
  services: DelegationServices,
  parent: SpawnChild["parent"],
) {
  const held = yield* services.database.showSession(parent.sessionId).pipe(
    Effect.map(({ session }) => Option.some(session)),
    Effect.catchIf(
      (error) => error.code === "resource_not_found",
      () => Effect.succeed(Option.none<Session>()),
    ),
  );
  if (Option.isNone(held)) return carriedGrant(parent);
  if (ENDED_STATES.has(held.value.state))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "A Session that has ended cannot spawn children.",
      ),
    );
  const recorded = recordedGrant(held.value);
  if (!sameGrant(recorded, carriedGrant(parent)))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The parent grant in the request does not match the parent Session's record.",
      ),
    );
  return recorded;
});

/**
 * Whether this Node admits the child: its grant stays inside the parent's
 * ceiling, the spawn caps admit one more child of the parent, and a
 * host-authority child runs where the Node's owner enabled the mode, on an
 * executor that honors it. A request this Node cannot verify fails closed.
 */
export const requireDelegationAdmission = Effect.fn(
  "Session.requireDelegationAdmission",
)(function* (
  services: DelegationServices,
  input: SpawnChild,
): Effect.fn.Return<void, NodeRuntimeError> {
  const ceiling = yield* parentCeiling(services, input.parent);
  const asked: SessionGrant = {
    hostAuthority: input.hostAuthority === true,
    ...(input.permission === undefined ? {} : { permission: input.permission }),
  };
  if (!sessionGrantWithin(asked, ceiling))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        SESSION_SPAWN_WIDER_ERROR_CODE,
        "A child Session cannot hold more host authority or a wider permission mode than its parent.",
      ),
    );
  yield* services.database.checkSpawnCaps(spawnClaim(input));
  if (input.hostAuthority !== true) return;
  yield* requireHostAuthorityEnabled(services.hostAuthority);
  yield* requireHostAuthorityExecutor(input.executor);
});
