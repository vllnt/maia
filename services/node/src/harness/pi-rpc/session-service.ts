import { createHash } from "node:crypto";

import { Effect, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { SessionRuntimeAdmission } from "../../session/runtime/index.js";
import {
  makeConversationRuntimeService,
  type SessionConversation,
} from "../conversation/index.js";
import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "../pi-managed/index.js";

import type { PiRpcFailure } from "./contract/index.js";
import type {
  PiRpcConversation,
  PiRpcSettlement,
} from "./runtime-probe/index.js";

const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 48);
const promptRequestId = (turnId: string): string =>
  `pi.rpc.turn.${hash(turnId)}`;

export type PiRpcSessionOpener = (input: {
  readonly activation: PiManagedSessionActivationInput;
}) => Effect.Effect<PiRpcConversation, PiRpcFailure, Scope.Scope>;

export type PiRpcRuntimeApplication = {
  readonly executableVersion: string;
  readonly openConversation: PiRpcSessionOpener;
};

const toNodeError = (failure: PiRpcFailure): NodeRuntimeError => {
  if (failure.reason === "saturated") {
    return makeNodeRuntimeError("saturated", failure.message, true);
  }
  if (failure.reason === "output_limit_exceeded") {
    return makeNodeRuntimeError("frame_too_large", failure.message);
  }
  if (
    failure.reason === "protocol_invalid" ||
    failure.reason === "invalid_request" ||
    failure.reason === "command_rejected"
  ) {
    return makeNodeRuntimeError("frame_invalid", failure.message);
  }
  if (
    failure.reason === "prompt_acceptance_unknown" ||
    failure.reason === "request_outcome_unknown"
  ) {
    return makeNodeRuntimeError("deadline_exceeded", failure.message);
  }
  if (failure.reason === "cleanup_unknown") {
    return makeNodeRuntimeError("outcome_unknown", failure.message);
  }
  return makeNodeRuntimeError("transport_failed", failure.message);
};

const textFromContentPart = (part: unknown): string => {
  if (typeof part === "string") return part;
  if (
    part !== undefined &&
    part !== null &&
    typeof part === "object" &&
    "text" in part &&
    typeof part.text === "string"
  ) {
    return part.text;
  }
  return "";
};

const assistantResponseText = (settlement: PiRpcSettlement): string => {
  const content = settlement.latestMessage?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(textFromContentPart).join("");
};

/** Adapts official Pi `--mode rpc` to the shared Session conversation port. */
const adaptConversation = (
  conversation: PiRpcConversation,
): SessionConversation => ({
  binding: {
    runtimeSessionId: conversation.activation.sessionId,
    runtimeThreadId: conversation.activation.sessionFile,
  },
  failure: conversation.failure.pipe(Effect.mapError(toNodeError)),
  prompt: (input) =>
    conversation.prompt(input).pipe(
      Effect.map((run) => ({
        requestId: run.requestId,
        settled: run.settled.pipe(
          Effect.mapError(toNodeError),
          // Pi runs without tools here, so no text is a failed exchange.
          Effect.flatMap((settlement) => {
            const responseText = assistantResponseText(settlement);
            return responseText.length === 0
              ? Effect.fail(
                  makeNodeRuntimeError(
                    "frame_invalid",
                    "The Pi RPC prompt settled without assistant text.",
                  ),
                )
              : Effect.succeed({ responseText });
          }),
        ),
      })),
      Effect.mapError(toNodeError),
    ),
});

export const makePiRpcRuntimeService = Effect.fn("PiRpc.makeRuntimeService")(
  function* (
    application: PiRpcRuntimeApplication,
    options: { readonly admission?: SessionRuntimeAdmission } = {},
  ): Effect.fn.Return<PiManagedRuntimeService, never, Scope.Scope> {
    return yield* makeConversationRuntimeService<PiManagedSessionActivationInput>(
      {
        executableVersion: application.executableVersion,
        openConversation: (input) =>
          application
            .openConversation(input)
            .pipe(Effect.map(adaptConversation), Effect.mapError(toNodeError)),
        runtimeName: "pi_rpc",
      },
      {
        ...(options.admission === undefined
          ? {}
          : { admission: options.admission }),
        requestIdFor: promptRequestId,
      },
    );
  },
);
