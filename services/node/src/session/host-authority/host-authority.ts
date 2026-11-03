import {
  HOST_AUTHORITY_DISABLED_ERROR_CODE,
  SESSION_PERMISSION_MODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Config, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

type ExecutorKind = keyof typeof SESSION_PERMISSION_MODES;

const OPERATOR_ACTOR_ID = "actor_local_user";

/** The Node's kill switch for host-authority Sessions (D-198). */
export const HOST_AUTHORITY_ENVIRONMENT_VARIABLE = "MAIA_HOST_AUTHORITY";

export type HostAuthoritySetting = "disabled" | "enabled";

/** The exact value `enabled` turns the mode on; anything else, or nothing, leaves it off. */
export const hostAuthoritySetting = (value?: string): HostAuthoritySetting =>
  value === "enabled" ? "enabled" : "disabled";

/** The kill switch as the Node's environment sets it, read once at start; unset reads as disabled. */
export const hostAuthorityFromEnvironment = Config.String(
  HOST_AUTHORITY_ENVIRONMENT_VARIABLE,
).pipe(
  Config.withDefault(""),
  Effect.orElseSucceed(() => ""),
  Effect.map(hostAuthoritySetting),
);

/** Create, start and resume of a host-authority Session refuse while the Node's owner has not enabled the mode. */
export const requireHostAuthorityEnabled = (
  setting?: HostAuthoritySetting,
): Effect.Effect<void, NodeRuntimeError> =>
  setting === "enabled"
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          HOST_AUTHORITY_DISABLED_ERROR_CODE,
          `Host-authority Sessions are disabled on this Node. Its owner enables them by starting the Node with ${HOST_AUTHORITY_ENVIRONMENT_VARIABLE}=enabled.`,
        ),
      );

/** A person at the operator's CLI or Desktop opts a Session out of the sandbox; a Session or a coordinator never does. */
export const hostAuthorityDeniedToSessions = () =>
  makeNodeRuntimeError(
    SESSION_ROLE_DENIED_ERROR_CODE,
    "Only a person can create a host-authority Session, from the CLI at a terminal or from Desktop.",
  );

const hostSessionOperatorOnly = () =>
  makeNodeRuntimeError(
    SESSION_ROLE_DENIED_ERROR_CODE,
    "Only a person can prompt, start, resume or answer a host-authority Session; no Session, orchestrator, coordinator, Routine or Run dispatch can.",
  );

/** The slice of the Node database these checks read; a structural type keeps this module out of the storage import cycle. */
type SessionReader = {
  readonly showSession: (
    sessionId: string,
  ) => Effect.Effect<
    { readonly session: { readonly containment?: string } },
    NodeRuntimeError
  >;
};
type TurnReader = SessionReader & {
  readonly showTurn: (
    turnId: string,
  ) => Effect.Effect<
    { readonly turn: { readonly sessionId: string } },
    NodeRuntimeError
  >;
};

/** The persisted mode, not the caller's claim, decides whether a Session has host authority. */
export const isHostAuthoritySession = (
  database: SessionReader,
  sessionId: string,
): Effect.Effect<boolean, NodeRuntimeError> =>
  database
    .showSession(sessionId)
    .pipe(Effect.map(({ session }) => session.containment === "none"));

/** A host-authority Session takes its prompts and its start from the operator alone. */
export const requireOperatorForHostSession = (
  database: SessionReader,
  sessionId: string,
  actorId: string,
): Effect.Effect<void, NodeRuntimeError> =>
  actorId === OPERATOR_ACTOR_ID
    ? Effect.void
    : isHostAuthoritySession(database, sessionId).pipe(
        Effect.flatMap((host) =>
          host ? Effect.fail(hostSessionOperatorOnly()) : Effect.void,
        ),
      );

/**
 * Refuses a caller that is not a person even though its actor is the operator's:
 * the coordinator holds the operator's bearer, and Run dispatch queues work on
 * the operator's behalf. Neither reaches a host-authority Session.
 */
export const denyHostSession = (
  database: SessionReader,
  sessionId: string,
): Effect.Effect<void, NodeRuntimeError> =>
  isHostAuthoritySession(database, sessionId).pipe(
    Effect.flatMap((host) =>
      host ? Effect.fail(hostSessionOperatorOnly()) : Effect.void,
    ),
  );

/** The same refusal for a turn, resolved to the Session that owns it. */
export const denyHostTurn = (
  database: TurnReader,
  turnId: string,
): Effect.Effect<void, NodeRuntimeError> =>
  database
    .showTurn(turnId)
    .pipe(
      Effect.flatMap(({ turn }) => denyHostSession(database, turn.sessionId)),
    );

/**
 * The executor kinds whose launch honors host authority, listed on purpose: a
 * new executor kind gets no host admission until someone lists it here.
 * Creation, start and resume refuse the others rather than run them inside the
 * Maia sandbox while the Session reports `containment: none`.
 */
const HOST_AUTHORITY_EXECUTORS: ReadonlySet<ExecutorKind> = new Set([
  "claude-code",
  "codex-cli",
]);

export const requireHostAuthorityExecutor = (
  kind: ExecutorKind,
): Effect.Effect<void, NodeRuntimeError> =>
  HOST_AUTHORITY_EXECUTORS.has(kind)
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `Host-authority Sessions are not implemented for ${kind}.`,
        ),
      );

/** A permission mode belongs to one vendor; the Node never maps one kind's value to the other's. */
export const requirePermissionForExecutor = (
  kind: ExecutorKind,
  permission?: string,
): Effect.Effect<void, NodeRuntimeError> =>
  permission === undefined ||
  (SESSION_PERMISSION_MODES[kind] as readonly string[]).includes(permission)
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `The permission mode '${permission}' is not one ${kind === "codex-cli" ? "Codex" : "Claude Code"} defines.`,
        ),
      );

/** A coordinator never changes a host-authority Session or one of its turns. */
export const guardCoordinatedTarget =
  (database: TurnReader) =>
  (target: { readonly sessionId: string } | { readonly turnId: string }) =>
    "sessionId" in target
      ? denyHostSession(database, target.sessionId)
      : denyHostTurn(database, target.turnId);
