import type { SessionAttachFrame } from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

export type AttachSessionInput = {
  readonly after?: { readonly epoch: string; readonly sequence: number };
  readonly sessionId: string;
};

/** One attachment's frames; discovery runs when the stream starts. */
export type SessionAttachStream = Stream.Stream<
  SessionAttachFrame,
  unknown,
  Crypto.Crypto
>;

/** `session.attach` through the SDK's discovered Node connection. */
export const makeAttachClient = (node: CliNodeOperations) => ({
  attachSession: (
    input: AttachSessionInput,
  ): CliNodeEffect<SessionAttachStream> =>
    node.runDiscoveryOperation((options) =>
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
