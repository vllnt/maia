import { createHash, randomUUID } from "node:crypto";

import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import type { ProcessResourceOwner } from "../contract/index.js";

export type InvocationAttachmentLaunchAuthorization = {
  readonly attachmentId: string;
  readonly parentProcessOwnerId?: string;
  readonly processOwnerId: string;
  readonly slotId: string;
};

export type InvocationAttachmentNativeLease = {
  readonly close: Effect.Effect<void, NodeRuntimeError>;
  readonly descriptor: number;
};

type PrivateLaunchAuthority = {
  readonly lease: InvocationAttachmentNativeLease;
  readonly processOwnerId: string;
  state: "available" | "consumed";
};

const launchAuthorities = new WeakMap<object, PrivateLaunchAuthority>();

const invalidAuthorization = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The Invocation attachment launch authorization is invalid.",
  );

export const invocationAttachmentProcessOwnerId = (
  owner: ProcessResourceOwner,
): string =>
  `process_${createHash("sha256")
    .update(
      JSON.stringify({
        commandId: owner.commandId,
        kind: owner.kind,
        sessionId: owner.sessionId,
        taskId: owner.taskId,
        terminalId: owner.terminalId,
        workspaceId: owner.workspaceId,
      }),
    )
    .digest("hex")}`;

export const verifyInvocationAttachmentInheritance = (
  registeredOwners: ReadonlyMap<string, string>,
  parentOwnerId: string,
  descendantOwnerId: string,
): Effect.Effect<void, NodeRuntimeError> => {
  if (
    parentOwnerId !== descendantOwnerId &&
    registeredOwners.has(parentOwnerId) &&
    !registeredOwners.has(descendantOwnerId)
  ) {
    return Effect.void;
  }
  return Effect.fail(invalidAuthorization());
};

export const issueInvocationAttachmentLaunchAuthorization = (input: {
  readonly attachmentId: string;
  readonly lease: InvocationAttachmentNativeLease;
  readonly owner: ProcessResourceOwner;
  readonly parentProcessOwnerId?: string;
}): InvocationAttachmentLaunchAuthorization => {
  const processOwnerId = invocationAttachmentProcessOwnerId(input.owner);
  const authorization = Object.freeze({
    attachmentId: input.attachmentId,
    ...(input.parentProcessOwnerId === undefined
      ? {}
      : { parentProcessOwnerId: input.parentProcessOwnerId }),
    processOwnerId,
    slotId: `invocation-slot-${randomUUID().replaceAll("-", "")}`,
  });
  launchAuthorities.set(authorization, {
    lease: input.lease,
    processOwnerId,
    state: "available",
  });
  return authorization;
};

export const requireInvocationAttachmentLaunchAuthorization = (
  authorization: InvocationAttachmentLaunchAuthorization,
  owner: ProcessResourceOwner,
): Effect.Effect<void, NodeRuntimeError> => {
  const authority = launchAuthorities.get(authorization);
  const processOwnerId = invocationAttachmentProcessOwnerId(owner);
  if (
    authority?.state !== "available" ||
    authority.processOwnerId !== processOwnerId ||
    authorization.processOwnerId !== processOwnerId
  ) {
    return Effect.fail(invalidAuthorization());
  }
  return Effect.void;
};

export const consumeInvocationAttachmentNativeLease = Effect.fn(
  "ProcessResourceManager.consumeInvocationAttachmentLease",
)(function* (
  authorization: InvocationAttachmentLaunchAuthorization,
  owner: ProcessResourceOwner,
) {
  const authority = launchAuthorities.get(authorization);
  const processOwnerId = invocationAttachmentProcessOwnerId(owner);
  if (
    authority?.state !== "available" ||
    authority.processOwnerId !== processOwnerId
  ) {
    return yield* Effect.fail(invalidAuthorization());
  }
  authority.state = "consumed";
  return authority.lease;
});
