import { Context, type Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

export type VoicePiRelayDispatch = {
  readonly body: string;
  readonly commandId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
};

export class VoicePiRelayEffect extends Context.Service<
  VoicePiRelayEffect,
  {
    readonly dispatch: (
      input: VoicePiRelayDispatch,
    ) => Effect.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
  }
>()("@maiaos/node/VoicePiRelayEffect") {}
