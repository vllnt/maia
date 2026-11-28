import { STATE_WORDS } from "../words";

import type {
  SessionGroup,
  SessionGroupId,
  SessionRow,
  SessionStatus,
} from "./model";

/** The headings are the shared state words, in capitals. */
const ORDER: readonly {
  readonly id: SessionGroupId;
  readonly label: string;
}[] = [
  { id: "needs-you", label: STATE_WORDS.needsYou.toUpperCase() },
  { id: "working", label: STATE_WORDS.working.toUpperCase() },
  { id: "idle", label: STATE_WORDS.ready.toUpperCase() },
  { id: "done", label: STATE_WORDS.finished.toUpperCase() },
];

/** The section a Session status falls in. */
export const groupOf = (status: SessionStatus): SessionGroupId => {
  switch (status) {
    case "done":
      return "done";

    // A failed Session waits on a person to decide what happens next.
    case "failed":
    case "needs-you":
      return "needs-you";

    // An unread result is ready: the Session waits for the next message.
    case "idle":
    case "unread":
      return "idle";

    case "running":
      return "working";
  }
};

/**
 * The Sessions panel's sections in display order, each keeping the input
 * order; the list skips a section with no Session. A section's count is
 * `sessions.length`.
 */
export const groupSessions = (
  sessions: readonly SessionRow[],
): readonly SessionGroup[] =>
  ORDER.map(({ id, label }) => ({
    id,
    label,
    sessions: sessions.filter(({ status }) => groupOf(status) === id),
  })).filter(({ sessions: listed }) => listed.length > 0);
