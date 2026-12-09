import type { SessionAttachFrame } from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

import {
  CliLocalNodeError,
  type CliNodeConnection,
  type CliNodeEffect,
  type CliNodeOperations,
  newCliIdentifier,
} from "../local-node/index.js";

export type AttachSessionInput = {
  readonly after?: { readonly epoch: string; readonly sequence: number };
  readonly sessionId: string;
};

/** One attachment's frames; discovery runs when the stream starts. */
export type SessionAttachStream = Stream.Stream<
  SessionAttachFrame,
  unknown,
  SecureRandom.SecureRandom
>;

/** The remote Node's attach stream over its SSH bridge; a paired Node's connection carries none. */
const attachOverBridge = (
  { attachSession }: CliNodeConnection,
  input: AttachSessionInput,
) =>
  attachSession === undefined
    ? Effect.fail(
        new CliLocalNodeError({
          error: {
            code: "command_not_implemented",
            message:
              "Session attach is unavailable over Node pairing: run it on the Node's host, or reach the Node over SSH.",
            retryable: false,
          },
        }),
      )
    : Effect.map(
        newCliIdentifier("request"),
        (messageId): SessionAttachStream =>
          attachSession(
            {
              ...(input.after === undefined ? {} : { after: input.after }),
              sessionId: input.sessionId,
            },
            { messageId },
          ),
      );

/** `session.attach` through the SDK's discovered Node connection, or a remote Node's bridge. */
export const makeAttachClient = (node: CliNodeOperations) => ({
  attachSession: (
    input: AttachSessionInput,
  ): CliNodeEffect<SessionAttachStream> =>
    node.remote
      ? node.runConnectionOperation((connection) =>
          attachOverBridge(connection, input),
        )
      : node.runDiscoveryOperation((options) =>
          Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
            Effect.map((sdk): SessionAttachStream =>
              sdk.attachSessionEffect(
                {
                  ...(input.after === undefined ? {} : { after: input.after }),
                  sessionId: input.sessionId,
                },
                options,
              ),
            ),
          ),
        ),
});
