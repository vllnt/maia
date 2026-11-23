import {
  MAX_TURN_ATTACHMENT_BYTES,
  TURN_ATTACHMENT_MEDIA_TYPES,
  type TurnAttachmentLimits,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { CurrentNodeSettings } from "../settings/index.js";

/** What a Node takes on a turn until a person narrows it: the protocol's ceiling and every type it lists. */
export const defaultTurnAttachmentLimits = {
  maxBytes: MAX_TURN_ATTACHMENT_BYTES,
  mediaTypes: TURN_ATTACHMENT_MEDIA_TYPES,
} as const satisfies TurnAttachmentLimits;

/**
 * The limits of `node.turn_attachment_max_bytes` and `node.turn_attachment_types`,
 * already checked by the one schema. The listed types come back in the
 * protocol's order, each once.
 */
export const readTurnAttachmentLimits = Effect.map(
  CurrentNodeSettings,
  ({ turnAttachmentMaxBytes, turnAttachmentTypes }): TurnAttachmentLimits => {
    const listed = new Set(
      turnAttachmentTypes.split(",").map((type) => type.trim()),
    );
    return {
      maxBytes: turnAttachmentMaxBytes,
      mediaTypes: TURN_ATTACHMENT_MEDIA_TYPES.filter((type) =>
        listed.has(type),
      ),
    };
  },
);
