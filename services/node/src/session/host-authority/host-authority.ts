import {
  HOST_AUTHORITY_DISABLED_ERROR_CODE,
  SESSION_ROLE_DENIED_ERROR_CODE,
  SESSION_SPAWN_WIDER_ERROR_CODE,
  sessionPermissionModes,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  isNodeAutomationActor,
  nodeAutomationActorId,
} from "../../node-automation/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { CurrentNodeSettings } from "../../settings/index.js";

const OPERATOR_ACTOR_ID = "actor_local_user";

export type HostAuthoritySetting = "disabled" | "enabled";

/** The Node's kill switch for host-authority Sessions (D-198): `node.host_authority` of `config.toml`, read once at start. */
export const hostAuthorityFromSettings: Effect.Effect<HostAuthoritySetting> =
  Effect.map(CurrentNodeSettings, (settings) => settings.hostAuthority);

/** Create, start and resume of a host-authority Session refuse while the Node's owner has not enabled the mode. */
export const requireHostAuthorityEnabled = (
  setting?: HostAuthoritySetting,
): Effect.Effect<void, NodeRuntimeError> =>
  setting === "enabled"
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          HOST_AUTHORITY_DISABLED_ERROR_CODE,
          'Host-authority Sessions are disabled on this Node. Its owner enables them with host_authority = "enabled" under [node] in config.toml and restarts the Node.',
        ),
      );

/** A person at the operator's CLI or Desktop opts a Session out of the sandbox; a Session or a coordinator never does. */
export const hostAuthorityDeniedToSessions = () =>
  makeNodeRuntimeError(
    SESSION_ROLE_DENIED_ERROR_CODE,
    "Only a person can create a host-authority Session, from the CLI at a terminal or from Desktop.",
  );

/**
 * A Session's credential creates sandboxed children alone (D-479), even from
 * a host-authority parent: host authority or a permission mode in its create
 * is wider than any child it may start.
 */
export const hostAuthorityWiderForChildren = () =>
  makeNodeRuntimeError(
    SESSION_SPAWN_WIDER_ERROR_CODE,
    "A Session creates sandboxed children only; drop hostAuthority and permission. Next: a person starts a host-authority Session with `maia session spawn --host-authority`.",
  );

const hostSessionOperatorOnly = () =>
  makeNodeRuntimeError(
    SESSION_ROLE_DENIED_ERROR_CODE,
    "Only a person can prompt, start, resume or answer a host-authority Session; no Session, orchestrator, coordinator, Routine or Run dispatch can.",
  );

/** The slice of the Node database these checks read; a structural type keeps this module out of the storage import cycle. */
type SessionReader = {
  readonly showSession: (sessionId: string) => Effect.Effect<
    {
      readonly session: {
        readonly containment?: string;
        readonly wakeOnChildSettle?: true;
      };
    },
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

/**
 * What the prompt check reads to admit a kept answer: the answers the Node
 * holds for questions a Node stop cut off. A reader without them admits none.
 */
type PrompterReader = SessionReader & {
  readonly approvals?: {
    readonly heldAnswers: Effect.Effect<
      readonly {
        readonly approvalId: string;
        readonly kind: string;
        readonly sessionId: string;
        readonly status: string;
      }[]
    >;
  };
};

const KEPT_ANSWER_PREFIX = nodeAutomationActorId("kept-answer", "");

/**
 * Whether the actor is the Node handing this Session the answer to its own
 * question, one a Node stop cut its turn off from, that a person answered
 * through `approval.respond`: the Node still holds that answer, for this
 * Session. After the hand-over the Node holds it no more, so no second
 * turn passes.
 */
const isOwnKeptAnswer = (
  database: PrompterReader,
  sessionId: string,
  actorId: string,
): Effect.Effect<boolean> => {
  const { approvals } = database;
  if (!actorId.startsWith(KEPT_ANSWER_PREFIX) || approvals === undefined)
    return Effect.succeed(false);
  const approvalId = actorId.slice(KEPT_ANSWER_PREFIX.length);
  return Effect.map(approvals.heldAnswers, (held) =>
    held.some(
      (approval) =>
        approval.approvalId === approvalId &&
        approval.sessionId === sessionId &&
        approval.kind === "question" &&
        approval.status === "answered",
    ),
  );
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
 * Who may queue a turn on a host-authority Session: the operator, the
 * Node's parent wake when a person created the Session with
 * `wakeOnChildSettle` (SELF-3). A person alone creates a host-authority
 * Session, so that opt-in is the person's consent; the wake's text is the
 * Node's own, naming children, their turns, states and request IDs and
 * nothing a child wrote. The Node's wake of the Session itself, when its
 * own background work ended, is the third: it acts for that Session alone,
 * and its text is the Node's report of the Session's own command, or no
 * text at all where the runtime already answers on its own. The Node's
 * hand-over of a kept answer is the fourth: in the Node's words, it carries
 * nothing but the answer `approval.respond` accepted for this Session's own
 * question, the one a Node stop cut off, which the worker would otherwise
 * take by asking again. The check refuses every other Node prompt.
 */
export const requirePrompterForHostSession = (
  database: PrompterReader,
  sessionId: string,
  actorId: string,
): Effect.Effect<void, NodeRuntimeError> =>
  actorId === OPERATOR_ACTOR_ID
    ? Effect.void
    : database.showSession(sessionId).pipe(
        Effect.flatMap(({ session }) =>
          session.containment !== "none" ||
          actorId === nodeAutomationActorId("self-wake", sessionId) ||
          (session.wakeOnChildSettle === true &&
            isNodeAutomationActor("parent-wake", actorId))
            ? Effect.succeed(true)
            : isOwnKeptAnswer(database, sessionId, actorId),
        ),
        Effect.flatMap((admitted) =>
          admitted ? Effect.void : Effect.fail(hostSessionOperatorOnly()),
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
 * The executor kinds whose launch honors host authority are the ones that
 * define permission modes, so a new kind gets no host admission until the
 * protocol lists its modes. Creation, start and resume refuse the others
 * rather than run them inside the Maia sandbox while the Session reports
 * `containment: none`.
 */
export const requireHostAuthorityExecutor = (
  kind: string,
): Effect.Effect<void, NodeRuntimeError> =>
  sessionPermissionModes(kind).length > 0
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `Host-authority Sessions are not implemented for ${kind}.`,
        ),
      );

/** A permission mode belongs to one vendor; the Node never maps one kind's value to the other's. */
export const requirePermissionForExecutor = (
  kind: string,
  permission?: string,
): Effect.Effect<void, NodeRuntimeError> =>
  permission === undefined || sessionPermissionModes(kind).includes(permission)
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `The permission mode '${permission}' is not one the ${kind} executor defines.`,
        ),
      );

/** A coordinator never changes a host-authority Session or one of its turns. */
export const guardCoordinatedTarget =
  (database: TurnReader) =>
  (target: { readonly sessionId: string } | { readonly turnId: string }) =>
    "sessionId" in target
      ? denyHostSession(database, target.sessionId)
      : denyHostTurn(database, target.turnId);
