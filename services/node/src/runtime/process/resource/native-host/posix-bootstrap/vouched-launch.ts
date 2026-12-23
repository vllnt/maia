import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import { DARWIN_SEATBELT_OWNERS } from "../../contract/index.js";
import {
  consumeInvocationAttachmentNativeLease,
  type InvocationAttachmentNativeLease,
} from "../../launch/index.js";
import type { NativeProcessHostArtifactLease } from "../artifact/index.js";

import type { HelperLaunch, VouchedHelperInput } from "./inputs.js";

export const consumeAttachmentLease = (
  input: VouchedHelperInput,
): Effect.Effect<
  InvocationAttachmentNativeLease | undefined,
  NodeRuntimeError
> =>
  input.authorization?.invocationAttachment === undefined
    ? Effect.succeed(void 0)
    : consumeInvocationAttachmentNativeLease(
        input.authorization.invocationAttachment,
        input.request.owner,
      );

/** What the helper's environment takes from a vouched launch. */
export const helperLaunch = (input: VouchedHelperInput): HelperLaunch => ({
  ...(input.authorization === undefined
    ? {}
    : { authorization: input.authorization }),
  ...(input.request.darwinSeatbelt === undefined
    ? {}
    : { darwinSeatbelt: input.request.darwinSeatbelt }),
  ...(input.request.filesystem === undefined
    ? {}
    : { filesystem: input.request.filesystem }),
  owner: input.request.owner,
  ...(input.request.readDenials === undefined
    ? {}
    : { readDenials: input.request.readDenials }),
});

/** An ACP tree on macOS runs under its Seatbelt profile or never starts. */
export const requireDarwinSeatbelt = (
  artifact: Pick<NativeProcessHostArtifactLease, "targetTriple">,
  request: Pick<HelperLaunch, "darwinSeatbelt" | "owner">,
): Effect.Effect<void, NodeRuntimeError> =>
  artifact.targetTriple.startsWith("darwin-") &&
  DARWIN_SEATBELT_OWNERS.has(request.owner.kind) &&
  request.darwinSeatbelt === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "An ACP tree on macOS needs its Seatbelt profile, so Maia does not start it.",
        ),
      )
    : Effect.void;
