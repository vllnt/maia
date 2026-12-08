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
  { id: "pinned", label: "PINNED" },
  { id: "working", label: STATE_WORDS.working.toUpperCase() },
  { id: "idle", label: STATE_WORDS.ready.toUpperCase() },
  { id: "done", label: STATE_WORDS.finished.toUpperCase() },
  { id: "snoozed", label: "SNOOZED" },
  { id: "archived", label: "ARCHIVED" },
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
 * The section a Session's row falls in: ARCHIVED for an archived one,
 * SNOOZED for one the person snoozed, NEEDS YOU before PINNED (what waits on
 * the person stays where every count looks for it), then PINNED, then its
 * status's section.
 */
export const sectionOf = ({
  archived,
  pinned,
  snoozedUntil,
  status,
}: Pick<
  SessionRow,
  "archived" | "pinned" | "snoozedUntil" | "status"
>): SessionGroupId => {
  if (archived === true) return "archived";
  if (snoozedUntil !== undefined) return "snoozed";
  const group = groupOf(status);
  return pinned === true && group !== "needs-you" ? "pinned" : group;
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
    sessions: sessions.filter((session) => sectionOf(session) === id),
  })).filter(({ sessions: listed }) => listed.length > 0);
