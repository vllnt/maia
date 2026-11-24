import {
  bucketOf,
  type SessionEntry,
  THREAD_BUCKETS,
  type ThreadBucket,
} from "./buckets";

const newestFirst = (
  field: "createdAt" | "updatedAt",
  left: SessionEntry,
  right: SessionEntry,
): number =>
  right.session[field].localeCompare(left.session[field]) ||
  right.session.id.localeCompare(left.session.id);

/**
 * The Session a project opens on: its newest root Session. Every Session is a
 * root today, because the record has no parent field, so this is the newest
 * Session of the project. This one function decides, so the slice that
 * gives a project its own primary Session changes this function alone.
 */
export const majorSessionOf = (
  entries: readonly SessionEntry[],
): SessionEntry | undefined =>
  [...entries].sort((left, right) => newestFirst("createdAt", left, right))[0];

/**
 * The Session the centre shows: the one the address names when the project
 * has it, else the project's major Session.
 */
export const focusedSessionOf = (
  entries: readonly SessionEntry[],
  requestedId?: string,
): SessionEntry | undefined =>
  entries.find(({ session }) => session.id === requestedId) ??
  majorSessionOf(entries);

/** The project's Sessions other than its major one, newest activity first. */
export const subSessionsOf = (
  entries: readonly SessionEntry[],
): readonly SessionEntry[] => {
  const major = majorSessionOf(entries);
  return entries
    .filter((entry) => entry.session.id !== major?.session.id)
    .sort((left, right) => newestFirst("updatedAt", left, right));
};

/** Sessions grouped into the sections of Threads, each with the newest activity first. */
export const groupThreads = (
  entries: readonly SessionEntry[],
): Readonly<Record<ThreadBucket, readonly SessionEntry[]>> => {
  const groups: Record<ThreadBucket, SessionEntry[]> = {
    done: [],
    idle: [],
    needsYou: [],
    working: [],
  };
  entries.forEach((entry) => {
    groups[bucketOf(entry)].push(entry);
  });
  THREAD_BUCKETS.forEach((bucket) => {
    groups[bucket].sort((left, right) => newestFirst("updatedAt", left, right));
  });
  return groups;
};

/** The name a Session without a title shows in every list. */
export const UNTITLED = "Untitled session";

/** The words that name a Session in a list. */
export const titleOf = ({ session }: SessionEntry): string =>
  session.title ?? UNTITLED;

/** The count of Sessions that wait on a person: the quiet count a collapsed project shows. */
export const needsYouCount = (entries: readonly SessionEntry[]): number =>
  entries.filter((entry) => bucketOf(entry) === "needsYou").length;
