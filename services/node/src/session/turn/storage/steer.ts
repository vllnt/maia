import type { PersistedCommand } from "../../../storage/journal/index.js";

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
