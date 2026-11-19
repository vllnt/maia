import {
  ADOPTION_REFUSED_ERROR_CODE,
  EXECUTOR_IDS,
  type SessionCreateParameters,
  type VendorExecutorId,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type HostAuthoritySetting,
  requireHostAuthorityEnabled,
  requirePermissionForExecutor,
} from "../../session/host-authority/index.js";

/** The Node settings host adoption reads; discovery's services carry them. */
export type HostAdoptionServices = {
  readonly claudeConfigRoot?: string;
  readonly hostAuthority?: HostAuthoritySetting;
  readonly hostClaudeConfigRoot?: string;
};

const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError(ADOPTION_REFUSED_ERROR_CODE, message);

/** What an adoption binds when its person opts the Session into host authority (D-198). */
export type HostAdoption = {
  readonly hostAuthority?: true;
  readonly permission?: NonNullable<SessionCreateParameters["permission"]>;
};

/** The host fields to bind when the adoption asks for host authority, none otherwise. */
export const hostAdoptionOf = (source: HostAdoption): HostAdoption =>
  source.hostAuthority === true
    ? {
        hostAuthority: true,
        ...(source.permission === undefined
          ? {}
          : { permission: source.permission }),
      }
    : {};

/**
 * A host Claude launches with the user's own config folder, not the Node's
 * `CLAUDE_CONFIG_DIR`. Discovery lists the Node's folder, so adopting from a
 * different one would resume against a store that lacks the session. Resume
 * asks again, since a Node restarted with another folder reads another store.
 */
const requireLaunchRoot = (
  services: Pick<
    HostAdoptionServices,
    "claudeConfigRoot" | "hostClaudeConfigRoot"
  >,
) =>
  services.claudeConfigRoot !== undefined &&
  services.claudeConfigRoot === services.hostClaudeConfigRoot
    ? Effect.void
    : Effect.fail(
        refused(
          "A host-authority Claude Code Session launches with the user's own Claude folder, which is not the folder this Node lists. Unset CLAUDE_CONFIG_DIR on the Node, or adopt without --host-authority.",
        ),
      );

/** A host Claude Session reads the launch root on every resume; any other Session has none to check. */
export const requireResumeLaunchRoot = (
  services: Pick<
    HostAdoptionServices,
    "claudeConfigRoot" | "hostClaudeConfigRoot"
  >,
  adoption: {
    readonly executor: VendorExecutorId;
    readonly hostAuthority: boolean;
  },
) =>
  adoption.hostAuthority && adoption.executor === EXECUTOR_IDS.claudeCode
    ? requireLaunchRoot(services)
    : Effect.void;

/**
 * Host adoption covers Claude Code sessions alone: its resume guard reads
 * Claude's session records. Codex host Sessions start new threads; the shared executor list
 * admits Codex for creation, so adoption names its own limit.
 */
const requireClaudeAdoption = (executor: VendorExecutorId) =>
  executor === EXECUTOR_IDS.claudeCode
    ? Effect.void
    : Effect.fail(
        refused(
          "Host authority adopts Claude Code sessions only. Adopt a Codex session without --host-authority.",
        ),
      );

/**
 * A host adoption needs the Node's owner to have enabled the mode, a Claude
 * Code session, a permission mode Claude Code defines and a session store the
 * launch reads. Preview and confirmation both ask, so a switch turned off
 * after the preview refuses.
 */
export const admitHostAdoption = (
  services: HostAdoptionServices,
  adoption: HostAdoption & { readonly executor: VendorExecutorId },
): Effect.Effect<void, NodeRuntimeError> =>
  adoption.hostAuthority === true
    ? requireHostAuthorityEnabled(services.hostAuthority).pipe(
        Effect.andThen(requireClaudeAdoption(adoption.executor)),
        Effect.andThen(
          requirePermissionForExecutor(adoption.executor, adoption.permission),
        ),
        Effect.andThen(requireLaunchRoot(services)),
      )
    : Effect.void;
