import { MAX_TURN_INPUT_BYTES } from "@maiaos/protocol";

import { utf8Suffix } from "../stream/index.js";

import { sanitizeSwitchText } from "./redact.js";

export type HandoffTurn = {
  /** The Session whose handoff this turn may carry (`HANDOFF_FROM_SQL`); none on any other turn. */
  readonly handoffFrom?: null | string;
  readonly inputText: string;
  readonly responseText: null | string;
};

/** A handoff reads the newest turns up to this count; older turns drop out. */
export const FORK_HANDOFF_TURN_LIMIT = 100;

/**
 * SQL for the Session a turn `t` of Session `s` may carry a handoff from:
 * the Session's `fork-of` label on its first turn that is no command line,
 * the one a fork or switch hands its source's turns to; NULL on any other.
 */
export const HANDOFF_FROM_SQL = `CASE WHEN t.sequence = (SELECT MIN(f.sequence)
  FROM session_turns AS f WHERE f.session_id = t.session_id
  AND substr(f.input_text, 1, 1) <> '/')
  THEN json_extract(s.labels_json, '$."fork-of"') END`;

const SEPARATOR = "\n\n";
const TRUNCATION = "[Truncated to fit 16 KiB: older text is left out.]";
const SWITCH_TRUNCATION =
  "[Truncated to fit prompt budget: older text is left out.]";
const MESSAGE = `${SEPARATOR}User:\n`;
const SIZE = /^(\d+) bytes, then the message to answer\.\n\n/u;
const bytes = (text: string): number => Buffer.byteLength(text, "utf8");
const leadOf = (sourceSessionId: string) =>
  `Context handoff from Session ${sourceSessionId}. Its earlier turns follow, oldest first, in the next `;

/** A handoff `forkHandoff` wrote, read back. */
export type ParsedHandoff = {
  /** What led the handoff, such as the turn-context blocks the executor received; empty for a turn as stored. */
  readonly before: string;
  /** The message to answer: what the person sent, or the prompt a fork reruns. */
  readonly message: string;
  /** The handoff left older text out of the turns. */
  readonly truncated: boolean;
  /** The source's turns as the handoff carried them. */
  readonly turns: string;
};

/**
 * The handoff from `sourceSessionId` that a text holds through its end,
 * from its start or a paragraph on: a turn as stored, or as the executor
 * received it after turn-context blocks. None for any other text. The
 * caller names the source from the Node's record, never from the text.
 */
export const parseHandoff = (
  text: string,
  sourceSessionId: string,
): ParsedHandoff | undefined => {
  const lead = SEPARATOR + leadOf(sourceSessionId);
  const at = (SEPARATOR + text).indexOf(lead);
  if (at === -1) return undefined;
  const after = text.slice(at + lead.length - SEPARATOR.length);
  const size = SIZE.exec(after);
  const turnBytes = Number(size?.[1]);
  if (size === null || turnBytes > MAX_TURN_INPUT_BYTES) return undefined;
  const body = after.slice(size[0].length);
  const truncated = body.startsWith(TRUNCATION + SEPARATOR);
  const rest = Buffer.from(
    truncated ? body.slice(TRUNCATION.length + SEPARATOR.length) : body,
  );
  const turns = rest.subarray(0, turnBytes).toString("utf8");
  const tail = rest.subarray(turnBytes).toString("utf8");
  if (bytes(turns) !== turnBytes || !tail.startsWith(MESSAGE)) return undefined;
  return {
    before: text.slice(0, Math.max(0, at - SEPARATOR.length)),
    message: tail.slice(MESSAGE.length),
    truncated,
    turns,
  };
};

/** The handoff a stored turn carries, when the Node marked it as the one that may (`handoffFrom`) and it starts with one. */
export const carriedBy = ({
  handoffFrom,
  inputText,
}: Pick<HandoffTurn, "handoffFrom" | "inputText">) => {
  const carried =
    typeof handoffFrom === "string"
      ? parseHandoff(inputText, handoffFrom)
      : undefined;
  return carried?.before === "" ? carried : undefined;
};

/** The turns a rerun turn carried from its own source, ahead of the source's turns. */
type Carried = Pick<ParsedHandoff, "truncated" | "turns">;

/**
 * One source turn as text. The turn that took the source's own handoff
 * gives the turns it carried and then its message, so a handoff of a
 * handoff carries each turn once; any other turn goes whole.
 */
const turnBlock = (turn: Carried | HandoffTurn, sanitize = false) => {
  const clean = (s: string) => (sanitize ? sanitizeSwitchText(s) : s);
  if ("turns" in turn)
    return { text: clean(turn.turns), truncated: turn.truncated };
  const carried = carriedBy(turn);
  const own = `User:\n${clean(carried?.message ?? turn.inputText)}${SEPARATOR}Assistant:\n${clean(turn.responseText ?? "")}`;
  return carried === undefined
    ? { text: own, truncated: false }
    : {
        text: clean(carried.turns) + SEPARATOR + own,
        truncated: carried.truncated,
      };
};

export type HandoffOptions = {
  readonly header?: string;
  readonly maxBytes?: number;
  readonly sanitize?: boolean;
};

const handoffHead = (
  sourceSessionId: string,
  customHeader: string | undefined,
  size: number,
) =>
  customHeader ??
  `${leadOf(sourceSessionId)}${String(size)} bytes, then the message to answer.`;

const renderHandoff = (
  sourceSessionId: string,
  turns: readonly (Carried | HandoffTurn)[],
  input: HandoffOptions & { readonly message: string },
): string => {
  const cap = input.maxBytes ?? MAX_TURN_INPUT_BYTES;
  const notice = input.sanitize ? SWITCH_TRUNCATION : TRUNCATION;
  const tail = `User:\n${input.message}`;
  const blocks = turns
    .slice(-FORK_HANDOFF_TURN_LIMIT)
    .map((t) => turnBlock(t, input.sanitize));
  const body = blocks.map(({ text }) => text).join(SEPARATOR);
  const headCap = handoffHead(sourceSessionId, input.header, cap);
  const room = cap - bytes([headCap, notice, "", tail].join(SEPARATOR));
  const kept = room <= 0 ? "" : utf8Suffix(body, room);
  if (kept === "")
    return input.header && bytes(`${headCap}${SEPARATOR}${tail}`) <= cap
      ? `${headCap}${SEPARATOR}${tail}`
      : input.message;
  const truncated =
    turns.length > FORK_HANDOFF_TURN_LIMIT ||
    blocks.some((block) => block.truncated) ||
    kept.length < body.length;
  return [
    handoffHead(sourceSessionId, input.header, bytes(kept)),
    ...(truncated ? [notice] : []),
    kept,
    tail,
  ].join(SEPARATOR);
};

/** The first turn of a forked or switched Session, keeping `message` whole. */
export const forkHandoff = (
  sourceSessionId: string,
  turns: readonly (Carried | HandoffTurn)[],
  message: string,
): string => renderHandoff(sourceSessionId, turns, { message });

/** Secret-safe, bounded switch handoff with allowlisted header; keeps `message` whole. */
export const switchHandoff = (
  sourceSessionId: string,
  turns: readonly (Carried | HandoffTurn)[],
  input: HandoffOptions & { readonly message: string },
): string =>
  renderHandoff(sourceSessionId, turns, { ...input, sanitize: true });
