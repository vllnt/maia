import type { AvatarTone, Project } from "../../preview-shell";
import type { SessionEntry } from "../../session-state";

import { runningChildrenOf, sessionRowOf, withRunningChildren } from "./rows";

/** The label that names a manager Session's owner ([D-201](https://maia-os.vllnt.com/en/docs/decisions#d-201)). */
export const OWNER_LABEL = "owner";

/**
 * Who the web app's manager Sessions belong to. The panel session names no
 * person yet (runtime ask R-WEB-ME), so every manager the web starts is the
 * Node operator's: the panel serves the operator's bearer alone.
 */
export const WEB_OWNER = "operator";

const newest = (left: SessionEntry, right: SessionEntry) =>
  right.session.createdAt.localeCompare(left.session.createdAt) ||
  right.session.id.localeCompare(left.session.id);

/**
 * A Project's manager Session: its newest top-level Session with an `owner`
 * label, the D-201 slot. The record does not carry `role`, so the label is
 * the evidence (runtime ask 5.2 makes it exact). None means the Project has
 * no manager yet: its chat is empty and the first message starts one.
 */
export const managerOf = (
  entries: readonly SessionEntry[],
): SessionEntry | undefined =>
  entries
    .filter(
      ({ session }) =>
        session.parentSessionId === undefined &&
        session.labels?.[OWNER_LABEL] !== undefined,
    )
    .toSorted(newest)[0];

/** The Sessions of a Project other than its manager, newest activity first: the right panel's rows. */
export const otherSessionsOf = (
  entries: readonly SessionEntry[],
  managerId: string | undefined,
): readonly SessionEntry[] =>
  entries
    .filter(({ session }) => session.id !== managerId)
    .toSorted(
      (left, right) =>
        right.session.updatedAt.localeCompare(left.session.updatedAt) ||
        right.session.id.localeCompare(left.session.id),
    );

/** A stable tone from an id: decoration, not data. */
const toneOf = (id: string): AvatarTone => {
  const sum = Array.from(
    { length: id.length },
    (_, index) => id.codePointAt(index) ?? 0,
  ).reduce((total, code) => total + code, 0);
  return ((sum % 4) + 1) as AvatarTone;
};

/** A Project's avatar: the first letter of its name on a tone drawn from its id. */
export const avatarOf = ({
  id,
  name,
}: {
  readonly id: string;
  readonly name: string;
}) => ({
  initial: (name.trim()[0] ?? "?").toUpperCase(),
  tone: toneOf(id),
});

/** What a settled turn says (`turn.show`): its answer's first line, or the code and words of its failure. */
export type TurnWords =
  string | { readonly code: string; readonly message: string };

/** A turn's words as one line. */
export const lineOf = (words: TurnWords): string =>
  typeof words === "string" ? words : words.message;

/** When the page read the Node, and the first line of each completed turn's answer it read, by turn id. */
export type Reading = {
  /** The clock at the read, in milliseconds. */
  readonly now: number;
  readonly results?: ReadonlyMap<string, TurnWords>;
};

const resultOf = ({ session }: SessionEntry, { results }: Reading) => {
  const words =
    session.latestTurnId === undefined
      ? undefined
      : results?.get(session.latestTurnId);
  return words === undefined ? "" : lineOf(words);
};

/**
 * One Project of the Node as the shell shows it: its Sessions but the
 * manager, each DONE row with its result. What waits on the person is in
 * the rows (`waitingOf`); the quiet unread count stays 0, since the Node
 * has no unread yet and counting the waiting rows there too counted each
 * twice.
 */
export const projectOf = (
  summary: { readonly id: string; readonly name: string },
  entries: readonly SessionEntry[],
  reading: Reading,
): Project => {
  const managerId = managerOf(entries)?.session.id;
  const others = otherSessionsOf(entries, managerId);
  const running = runningChildrenOf(entries);
  return {
    avatar: avatarOf(summary),
    id: summary.id,
    ...(managerId === undefined ? {} : { managerSessionId: managerId }),
    name: summary.name,
    sessions: others.map((entry) =>
      withRunningChildren(
        sessionRowOf(entry, reading.now, resultOf(entry, reading)),
        running,
      ),
    ),
    unread: 0,
  };
};
