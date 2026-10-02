import type { Effect } from "effect";

import { nextCompactId } from "../../../platform/runtime/index.ts";
import type {
  LiveTerminalControllerLease,
  LiveTerminalSession,
} from "../client/index.ts";

import type { TerminalSessionResources } from "./resources";

export type TerminalMutationAuthority = {
  readonly lease: LiveTerminalControllerLease;
  readonly revision: string;
  readonly session: LiveTerminalSession;
};

export const terminalCommandId = (kind: string): Effect.Effect<string> =>
  nextCompactId(`desktop_${kind}`);

export const terminalResultAcknowledged = (result: {
  readonly outcome?: string;
}): boolean => result.outcome === "acknowledged";

export const terminalErrorReason = (error: unknown): unknown =>
  error !== null && typeof error === "object"
    ? Reflect.get(error, "reason")
    : undefined;

export const terminalMutationAuthority = (
  resources: TerminalSessionResources,
): TerminalMutationAuthority | undefined => {
  const lease = resources.controller;
  const session = resources.session;
  const revision = resources.terminalRevision ?? session?.revision;
  return lease?.state === "active" &&
    session?.state === "running" &&
    revision !== undefined
    ? { lease, revision, session }
    : undefined;
};

export const terminalControllerParameters = (
  lease: LiveTerminalControllerLease,
) => ({
  epoch: lease.epoch,
  expiresAt: lease.expiresAt,
  id: lease.id,
  revision: lease.revision,
  terminalGeneration: lease.terminalGeneration,
  terminalId: lease.terminalId,
});
