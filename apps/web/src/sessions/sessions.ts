import type { Session } from "@maiaos/sdk";
import { Effect } from "effect";

import { readNode } from "../connection";

/** How a state reads at a glance: the colour of its dot. */
export type SessionTone = "danger" | "neutral" | "success" | "warning";

/** What the Sessions page shows of a Session. */
export type SessionRow = {
  readonly id: string;
  readonly state: string;
  readonly title: string;
  readonly tone: SessionTone;
  /** The ISO instant, for the `datetime` attribute. */
  readonly updatedAt: string;
  /** The same instant in words a person reads: UTC, so the server and the browser agree. */
  readonly updatedLabel: string;
};

const UNTITLED = "Untitled Session";

const MINUTE_LENGTH = "2026-11-23T08:00".length;

/** `2026-11-23T08:00:00.000Z` as `2026-11-23 08:00 UTC`; a value of another shape stays as given. */
const instantLabel = (instant: string): string =>
  instant.endsWith("Z")
    ? `${instant.slice(0, MINUTE_LENGTH).replace("T", " ")} UTC`
    : instant;

/** `waiting-approval` as `Waiting approval`. */
const stateLabel = (state: string): string =>
  `${state.charAt(0).toUpperCase()}${state.slice(1).replaceAll("-", " ")}`;

const STATE_TONES: Readonly<Record<Session["state"], SessionTone>> = {
  failed: "danger",
  idle: "neutral",
  interrupted: "warning",
  recovering: "warning",
  running: "success",
  starting: "warning",
  stopped: "neutral",
  stopping: "warning",
  ["waiting-approval"]: "warning",
};

export const sessionRow = ({
  id,
  state,
  title,
  updatedAt,
}: Session): SessionRow => ({
  id,
  state: stateLabel(state),
  title: title ?? UNTITLED,
  tone: STATE_TONES[state],
  updatedAt,
  updatedLabel: instantLabel(updatedAt),
});

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;

/**
 * The first page of the Node's Sessions, from `session.list`: those of one
 * Project, or every Session the Node lists when the caller names none.
 */
export const listSessions = (projectId?: string) =>
  readNode((client, options) =>
    client.listSessions(
      { limit: PAGE_SIZE, ...(projectId === undefined ? {} : { projectId }) },
      options,
    ),
  ).pipe(
    Effect.map(({ items }): readonly SessionRow[] => items.map(sessionRow)),
  );

/** The Sessions of each Project, by Project id: one read per Project, four at a time. */
export const listProjectSessions = (projectIds: readonly string[]) =>
  Effect.forEach(
    projectIds,
    (projectId) =>
      Effect.map(listSessions(projectId), (rows) => [projectId, rows] as const),
    { concurrency: 4 },
  ).pipe(
    Effect.map(
      (entries): ReadonlyMap<string, readonly SessionRow[]> => new Map(entries),
    ),
  );
