import type { Session } from "@maiaos/sdk";

import type { SessionAttention, SessionEntry } from "../session-state";

/** The instant the fixtures share unless a test sets its own. */
export const FIXTURE_AT = "2026-11-23T08:00:00.000Z";

/** A Session record as `session.list` answers it, with the fields a test sets on top. */
export const sessionOf = (fields: Partial<Session> = {}): Session => ({
  createdAt: FIXTURE_AT,
  id: "session_one",
  projectId: "project_one",
  revision: "1",
  schemaVersion: 4,
  state: "running",
  updatedAt: FIXTURE_AT,
  workspaceId: "workspace_one",
  workspaceRevision: "1",
  ...fields,
});

/** A listed Session, with the attention flag the list gave it when a test sets one. */
export const entryOf = (
  fields: Partial<Session> = {},
  attention?: SessionAttention,
): SessionEntry => ({
  ...(attention === undefined ? {} : { attention }),
  session: sessionOf(fields),
});
