import type { PreviewData, Project, SessionRow } from "../..";
import type { Binding } from "../document";

/** The part of the shell's live data the Sessions source reads. */
export type SessionsData = Pick<
  PreviewData,
  "agentSessions" | "looseSessions"
> & {
  readonly projects: readonly Pick<Project, "sessions">[];
};

/**
 * The Sessions a widget shows: every Session the shell already follows (each
 * Project's, the ones in no Project, each Agent's), once, kept when its
 * status is one the binding names. The shell's live read (`session.list`,
 * polled today, pushed once the browser stream relay exists) feeds it, so a
 * widget adds no read of its own.
 */
export const sessionRowsOf = (
  data: SessionsData,
  { status }: Binding,
): readonly SessionRow[] => {
  const every = [
    ...data.projects.flatMap(({ sessions }) => sessions),
    ...(data.looseSessions ?? []),
    ...Object.values(data.agentSessions ?? {}).flat(),
  ];
  const once = [...new Map(every.map((row) => [row.id, row])).values()];
  return status === undefined
    ? once
    : once.filter((row) => status.includes(row.status));
};

/** What of a click decides who handles it. */
export type Click = {
  readonly altKey: boolean;
  readonly button: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
};

/**
 * Whether a click on a link is the plain one the shell handles itself. A
 * click with a modifier or another button asks the browser for a new tab,
 * a new window or a download, and stays the browser's.
 */
export const isPlainClick = ({
  altKey,
  button,
  ctrlKey,
  metaKey,
  shiftKey,
}: Click): boolean =>
  button === 0 && !altKey && !ctrlKey && !metaKey && !shiftKey;
