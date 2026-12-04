import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import { MAX_TURN_INPUT_BYTES } from "@maiaos/protocol";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import { utf8Suffix } from "../stream/index.js";

type ForkConfirmation = Extract<
  LocalNodeRequestPayload,
  { readonly method: "session.fork.confirm" }
>["parameters"];

/** What a preview binds: the operation, the actor, the command, the Session at its revision, the turn, the checkpoint and any resend of the turn. */
export const forkDigest = (
  actorId: string,
  input: Omit<ForkConfirmation, "inputDigest" | "proof" | "validUntil">,
): string =>
  hash(
    canonicalJson({
      actorId,
      ...(input.checkpoint === undefined
        ? {}
        : { checkpoint: input.checkpoint }),
      commandId: input.commandId,
      expectedRevision: input.expectedRevision,
      method: "session.fork.confirm",
      ...(input.resend === undefined ? {} : { resend: input.resend }),
      sessionId: input.sessionId,
      turnId: input.turnId,
    }),
  );

export type ForkResend = NonNullable<ForkConfirmation["resend"]>;

/** The label a resending fork carries: a retry, or an edit with a digest of its text, so the same command ID with other text is another create. */
export const resendLabel = (resend: ForkResend): string =>
  resend.text === undefined
    ? "retry"
    : `edit:${hash(resend.text).slice(0, 16)}`;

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
 * The first turn of a forked Session: the source's completed turns, oldest
 * first, clipped to one turn input with a marker. It holds prompts, response
 * texts and the source's ID, never an environment value or credential. A
 * fork that resends a turn ends with that turn's prompt, kept whole: with no
 * earlier turn, or no room for one, the prompt alone.
 */
export const forkHandoff = (
  sourceSessionId: string,
  turns: readonly HandoffTurn[],
  resend?: string,
): string => {
  const source = `Context handoff from Session ${sourceSessionId}.`;
  if (resend === undefined) {
    const header = `${source} Its completed turns follow, oldest first. Continue from them.`;
    return clipped(header, turns, roomFor(header));
  }
  const header = `${source} Its earlier turns follow, oldest first, then the message to answer.`;
  const tail = `User:\n${resend}`;
  const room = roomFor(header, tail);
  if (turns.length === 0 || room <= 0) return resend;
  return [clipped(header, turns, room), tail].join(SEPARATOR);
};
