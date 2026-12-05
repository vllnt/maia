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
const MESSAGE = `${SEPARATOR}User:\n`;
const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/** The header names the source and the byte length of the turns after it, so a reader finds where the message starts. */
const headerOf = (sourceSessionId: string, turnBytes: number): string =>
  `Context handoff from Session ${sourceSessionId}. Its earlier turns follow, oldest first, in the next ${String(turnBytes)} bytes, then the message to answer.`;

/** `headerOf`'s text at the start of a text or of one of its paragraphs. */
const HEADER =
  /(?:^|\n\n)Context handoff from Session ([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\. Its earlier turns follow, oldest first, in the next (\d{1,5}) bytes, then the message to answer\.\n\n/u;

/** A handoff `forkHandoff` wrote, read back. */
export type ParsedHandoff = {
  /** What led the handoff, such as the turn-context blocks the executor received; empty for a turn as stored. */
  readonly before: string;
  /** The message to answer: what the person sent, or the prompt a fork reruns. */
  readonly message: string;
  readonly sourceSessionId: string;
  /** The handoff left older text out of the turns. */
  readonly truncated: boolean;
  /** The source's turns as the handoff carried them. */
  readonly turns: string;
};

/**
 * The handoff a text holds through its end, when `forkHandoff` wrote one:
 * a turn as stored, or as the executor received it after turn-context
 * blocks. None for any other text.
 */
export const parseHandoff = (text: string): ParsedHandoff | undefined => {
  const header = HEADER.exec(text);
  if (header === null) return undefined;
  const [whole, sourceSessionId = "", size = ""] = header;
  const after = text.slice(header.index + whole.length);
  const truncated = after.startsWith(`${TRUNCATION}${SEPARATOR}`);
  const rest = Buffer.from(
    truncated ? after.slice(TRUNCATION.length + SEPARATOR.length) : after,
  );
  const turnBytes = Number(size);
  const turns = rest.subarray(0, turnBytes).toString("utf8");
  const tail = rest.subarray(turnBytes).toString("utf8");
  if (bytes(turns) !== turnBytes || !tail.startsWith(MESSAGE)) return undefined;
  return {
    before: text.slice(0, header.index),
    message: tail.slice(MESSAGE.length),
    sourceSessionId,
    truncated,
    turns,
  };
};

/**
 * One source turn as text. A turn that took a handoff itself, such as a
 * successor's first turn, gives the turns it carried and then its own
 * message, so a handoff of a handoff carries each turn once.
 */
const turnBlock = ({ inputText, responseText }: HandoffTurn) => {
  const carried = parseHandoff(inputText);
  const own = `User:\n${carried?.message ?? inputText}${SEPARATOR}Assistant:\n${responseText ?? ""}`;
  return carried === undefined
    ? { text: own, truncated: false }
    : {
        text: `${carried.turns}${SEPARATOR}${own}`,
        truncated: carried.truncated,
      };
};

/**
 * The first turn of a forked or switched Session: a header that names the
 * source and the byte length of its turns, the source's turns, oldest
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
  const tail = `User:\n${message}`;
  const widestHeader = headerOf(sourceSessionId, MAX_TURN_INPUT_BYTES);
  const room =
    MAX_TURN_INPUT_BYTES -
    bytes([widestHeader, TRUNCATION, "", tail].join(SEPARATOR));
  const blocks = turns.slice(-FORK_HANDOFF_TURN_LIMIT).map(turnBlock);
  const body = blocks.map(({ text }) => text).join(SEPARATOR);
  const kept = room <= 0 ? "" : utf8Suffix(body, room);
  if (kept === "") return message;
  const truncated =
    turns.length > FORK_HANDOFF_TURN_LIMIT ||
    blocks.some((block) => block.truncated) ||
    kept.length < body.length;
  return [
    headerOf(sourceSessionId, bytes(kept)),
    ...(truncated ? [TRUNCATION] : []),
    kept,
    tail,
  ].join(SEPARATOR);
};
