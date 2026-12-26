import type { Turn } from "@maiaos/protocol";

import type { PersistedCommand } from "../../../../storage/journal/index.js";

/**
 * What a send stores beside its turn when the message reached a running turn:
 * the path it took and that turn. A queued send stores the bare turn, as it
 * always did.
 */
type NowDelivery = {
  readonly path: "interrupt-restart" | "native";
  readonly sourceTurnId: string;
};

/** The stored result of a send, with the path it took when it reached a running turn. */
export const nowDeliveryResultJson = (
  turn: Turn,
  delivery: NowDelivery | undefined,
): string =>
  JSON.stringify(delivery === undefined ? turn : { ...delivery, turn });

/**
 * The receipt of a native steer, which the Node commits after the running turn
 * took the input. Each command ID owns one journal stream, so a second commit
 * under the ID reads the first. The event and the stored result name the
 * Session and the turn; the input appears as the digest the person confirmed,
 * never as text.
 */
export const nativeSteerCommand = (input: {
  readonly actorId: string;
  readonly commandId: string;
  readonly requestDigest: string;
  readonly sessionId: string;
  readonly turnId: string;
}): PersistedCommand => {
  const target = { sessionId: input.sessionId, turnId: input.turnId };
  return {
    actorId: input.actorId,
    aggregateId: input.commandId,
    aggregateType: "turn-steer",
    commandId: input.commandId,
    eventPayloadJson: JSON.stringify({
      ...target,
      inputDigest: input.requestDigest,
    }),
    eventType: "turn.steered",
    expectedRevision: 0n,
    method: "turn.steer.confirm",
    requestDigest: input.requestDigest,
    resultJson: JSON.stringify(target),
    targetId: input.turnId,
    targetType: "turn",
  };
};

/**
 * The receipt of a `turn.send` with `delivery: "now"` that the running turn
 * took natively: a native steer's receipt under the send's method. It stores
 * the running turn as the send's turn, since the send made none.
 */
export const nativeSendCommand = (
  input: Parameters<typeof nativeSteerCommand>[0],
  turn: Turn,
): PersistedCommand => ({
  ...nativeSteerCommand(input),
  method: "turn.send",
  resultJson: nowDeliveryResultJson(turn, {
    path: "native",
    sourceTurnId: turn.id,
  }),
});
