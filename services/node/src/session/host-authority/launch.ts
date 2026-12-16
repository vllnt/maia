import { Effect } from "effect";

import type { ToolRulesService } from "../../tool-rules/index.js";

import {
  type HostAuthoritySetting,
  isHostAuthoritySession,
  requireHostAuthorityEnabled,
  requireOperatorForHostSession,
} from "./host-authority.js";

/** What a start or resume checks before it persists anything. */
export type LaunchCheckServices = {
  readonly database: Parameters<typeof isHostAuthoritySession>[0] & {
    readonly toolRules: Pick<ToolRulesService, "check">;
  };
  /** The Node's kill switch for host-authority Sessions; absent means disabled. */
  readonly hostAuthority?: HostAuthoritySetting;
  /**
   * A send's wake of a Session that does not run: an invalid tool rules
   * file does not refuse it, and each of its requests goes to a person.
   */
  readonly woken?: boolean;
};

/**
 * Start and resume of a host-authority Session answer to the operator alone and
 * refuse while the Node's owner has the mode off; the persisted mode decides.
 * A Project's invalid tool rules file refuses either, unless a send woke it.
 */
export const requireLaunchAllowed = Effect.fn("Session.requireLaunchAllowed")(
  function* (
    services: LaunchCheckServices,
    sessionId: string,
    actorId: string,
  ) {
    yield* requireOperatorForHostSession(services.database, sessionId, actorId);
    if (yield* isHostAuthoritySession(services.database, sessionId))
      yield* requireHostAuthorityEnabled(services.hostAuthority);
    if (services.woken !== true)
      yield* services.database.toolRules.check(sessionId);
  },
);
