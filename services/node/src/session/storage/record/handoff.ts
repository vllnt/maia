import { MAX_TURN_INPUT_BYTES } from "@maiaos/protocol";

import { utf8Suffix } from "../../stream/index.js";

export type HandoffTurn = {
  readonly inputText: string;
  readonly responseText: null | string;
};

/** A handoff reads the newest turns up to this count; older turns drop out. */
export const FORK_HANDOFF_TURN_LIMIT = 100;

const SEPARATOR = "\n\n";
const TRUNCATION = "[Truncated to fit 16 KiB: older text is left out.]";
const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

const turnBlocks = (turns: readonly HandoffTurn[]): string =>
  turns
    .slice(-FORK_HANDOFF_TURN_LIMIT)
    .map(
      ({ inputText, responseText }) =>
        `User:\n${inputText}${SEPARATOR}Assistant:\n${responseText ?? ""}`,
    )
    .join(SEPARATOR);

/** The header, a marker when it leaves older text out, and the newest text of the turns that fits in `room` bytes. */
const clipped = (
  header: string,
  turns: readonly HandoffTurn[],
  room: number,
): string => {
  const body = turnBlocks(turns);
  const truncated =
    turns.length > FORK_HANDOFF_TURN_LIMIT || bytes(body) > room;
  return [header, ...(truncated ? [TRUNCATION] : []), utf8Suffix(body, room)]
    .filter((part) => part !== "")
    .join(SEPARATOR);
};

/** Bytes a handoff keeps for its turns beside the header, the marker and `tail`. */
const roomFor = (...parts: readonly string[]): number =>
  MAX_TURN_INPUT_BYTES - bytes([...parts, TRUNCATION, ""].join(SEPARATOR));

/**
 * The first turn of a forked or switched Session: the source's turns, oldest
 * first, clipped to one turn input with a marker, then the message to
 * answer, kept whole: the prompt a fork reruns, or the person's first
 * message to a Session that started idle. With no earlier turn, or no room
 * for one, the message alone. It holds prompts, response texts and the
 * source's ID, never an environment value or credential.
 */
export const forkHandoff = (
  sourceSessionId: string,
  turns: readonly HandoffTurn[],
  message: string,
): string => {
  const header = `Context handoff from Session ${sourceSessionId}. Its earlier turns follow, oldest first, then the message to answer.`;
  const tail = `User:\n${message}`;
  const room = roomFor(header, tail);
  if (turns.length === 0 || room <= 0) return message;
  return [clipped(header, turns, room), tail].join(SEPARATOR);
};
