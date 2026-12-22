import { MAX_TURN_INPUT_BYTES, type Session } from "@maiaos/sdk";

/** How a message reaches a Session whose turn runs: behind the turn, or into it. */
export type SendMode = "queue" | "steer";

/**
 * What the composer can do for a Session: `running` when a turn runs (a message
 * queues or steers), `idle` when the next message starts a turn, and `closed`
 * when the Session no longer takes messages.
 */
export type ComposerState = "closed" | "idle" | "running";

/** The placeholder while nothing runs. */
export const IDLE_PLACEHOLDER = "Ask or start a task...";

/** The placeholder of a Session that no longer takes messages. */
export const CLOSED_PLACEHOLDER =
  "This Session has stopped and takes no messages.";

const PLACEHOLDERS: Readonly<
  Record<ComposerState, Readonly<Record<SendMode, string>>>
> = {
  closed: { queue: CLOSED_PLACEHOLDER, steer: CLOSED_PLACEHOLDER },
  idle: { queue: IDLE_PLACEHOLDER, steer: IDLE_PLACEHOLDER },
  running: {
    queue: "A turn is running. Your message queues behind it.",
    steer: "A turn is running. Your message steers it live.",
  },
};

const CLOSED_STATES: ReadonlySet<Session["state"]> = new Set([
  "failed",
  "stopped",
  "stopping",
]);

/** The composer's state for a Session, given whether a turn runs now. */
export const composerStateOf = (
  session: Session,
  turnRunning: boolean,
): ComposerState => {
  if (
    CLOSED_STATES.has(session.state) ||
    (session.worktree !== undefined && session.worktree.state !== "active")
  )
    return "closed";
  return turnRunning ? "running" : "idle";
};

/** The mode a message goes by: a running turn takes a steer, and any other state queues. */
export const modeFor = (state: ComposerState, chosen: SendMode): SendMode =>
  state === "running" ? chosen : "queue";

/** What the field says: for a running turn, whether the message queues or steers. */
export const placeholderFor = (state: ComposerState, mode: SendMode): string =>
  PLACEHOLDERS[state][modeFor(state, mode)];

/** Why the Node would refuse this text, in the person's words, or `undefined` when it takes it. */
export const sendProblem = (text: string): string | undefined => {
  if (text.trim() === "") return "Write a message first.";
  const bytes = new TextEncoder().encode(text).byteLength;
  return bytes > MAX_TURN_INPUT_BYTES
    ? `The message is ${String(bytes)} bytes. The limit is ${String(MAX_TURN_INPUT_BYTES)}.`
    : undefined;
};

/** The words on the Send button for a mode: a steer says what it does. */
export const SEND_LABELS: Readonly<Record<SendMode, string>> = {
  queue: "Send",
  steer: "Steer",
};
