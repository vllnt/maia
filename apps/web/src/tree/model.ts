import { projectHref, sessionHref } from "../navigation";
import type { ProjectSummary } from "../projects";
import {
  markOf,
  needsYouCount,
  relativeAge,
  type SessionEntry,
  type SessionMark,
  subSessionsOf,
  titleOf,
} from "../session-state";

/** One sub-session under its project: a single line. */
export type TreeSession = {
  /** How long since the Session last changed: `19m`, `1h`, `12h`. */
  readonly age: string;
  /** True for the Session the centre shows. */
  readonly current: boolean;
  readonly href: string;
  readonly id: string;
  /** What the Session waits on a person for; none when it waits on nothing. */
  readonly mark?: SessionMark;
  readonly title: string;
};

/** One project of the tree with its sub-sessions. */
export type TreeProject = {
  /** True for the project the page works in. */
  readonly current: boolean;
  readonly href: string;
  readonly id: string;
  readonly name: string;
  /** Sessions of the project that wait on a person, the major one included. */
  readonly needsYou: number;
  readonly sessions: readonly TreeSession[];
};

/** The inputs of the tree. */
export type TreeInput = {
  /** The project the page works in. */
  readonly activeId?: string;
  /** Text a project name must contain, ignoring case; blank keeps every project. */
  readonly filter?: string;
  /** The Session the centre shows. */
  readonly focusedId?: string;
  /** The clock at the read, in milliseconds. */
  readonly now: number;
  readonly projects: readonly ProjectSummary[];
  readonly sessions: ReadonlyMap<string, readonly SessionEntry[]>;
};

/** True when a name holds the filter text, ignoring case; a blank filter keeps every name. */
export const matchesFilter = (name: string, filter = ""): boolean => {
  const wanted = filter.trim().toLowerCase();
  return wanted === "" || name.toLowerCase().includes(wanted);
};

/** What a row needs to know about the Project it sits in. */
type RowContext = {
  readonly focusedId?: string;
  readonly isActive: boolean;
  readonly now: number;
  readonly projectId: string;
};

const rowOf = (
  entry: SessionEntry,
  { focusedId, isActive, now, projectId }: RowContext,
): TreeSession => {
  const mark = markOf(entry);
  return {
    age: relativeAge(entry.session.updatedAt, now),
    current: isActive && entry.session.id === focusedId,
    href: sessionHref(projectId, entry.session.id),
    id: entry.session.id,
    ...(mark === undefined ? {} : { mark }),
    title: titleOf(entry),
  };
};

/**
 * The tree the sidebar draws: each project that passes the filter, with its
 * sub-sessions (everything but the major Session, which the project row
 * opens) with the newest activity first. A project whose Sessions are not read
 * yet lists none.
 */
export const treeOf = ({
  activeId,
  filter,
  focusedId,
  now,
  projects,
  sessions,
}: TreeInput): readonly TreeProject[] =>
  projects
    .filter(({ name }) => matchesFilter(name, filter))
    .map(({ id, name }) => {
      const entries = sessions.get(id) ?? [];
      const context = {
        focusedId,
        isActive: id === activeId,
        now,
        projectId: id,
      };
      return {
        current: context.isActive,
        href: projectHref(id),
        id,
        name,
        needsYou: needsYouCount(entries),
        sessions: subSessionsOf(entries).map((entry) => rowOf(entry, context)),
      };
    });
