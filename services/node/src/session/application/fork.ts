import { MAX_TURN_INPUT_BYTES } from "@maiaos/protocol";

import { utf8Suffix } from "../stream/index.js";

export type HandoffTurn = {
  readonly inputText: string;
  readonly responseText: null | string;
};

/** A handoff reads the newest turns up to this count; older turns drop out. */
export const FORK_HANDOFF_TURN_LIMIT = 100;

const SEPARATOR = "\n\n";
const TRUNCATION = "[Truncated to fit 16 KiB: older text is left out.]";
const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/**
 * The first turn of a forked Session: the source's completed turns, oldest
 * first, clipped to one turn input with a marker. It holds prompts, response
 * texts and the source's ID, never an environment value or credential.
 */
export const forkHandoff = (
  sourceSessionId: string,
  turns: readonly HandoffTurn[],
): string => {
  const header = `Context handoff from Session ${sourceSessionId}. Its completed turns follow, oldest first. Continue from them.`;
  const body = turns
    .slice(-FORK_HANDOFF_TURN_LIMIT)
    .map(
      ({ inputText, responseText }) =>
        `User:\n${inputText}${SEPARATOR}Assistant:\n${responseText ?? ""}`,
    )
    .join(SEPARATOR);
  const reserved = bytes([header, TRUNCATION, ""].join(SEPARATOR));
  const room = MAX_TURN_INPUT_BYTES - reserved;
  const truncated =
    turns.length > FORK_HANDOFF_TURN_LIMIT || bytes(body) > room;
  return [header, ...(truncated ? [TRUNCATION] : []), utf8Suffix(body, room)]
    .filter((part) => part !== "")
    .join(SEPARATOR);
};
