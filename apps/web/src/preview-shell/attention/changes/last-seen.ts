import { Effect } from "effect";

import { readKey, writeKey } from "../../../browser-store";

import { decodeStoredSeen, encodeSeen, type Seen } from "./changes";

/**
 * Where this browser keeps a Workspace's last look, per browser: a
 * look synced across a person's devices needs the Node to keep it (N3).
 */
export const seenKey = (workspaceId: string) =>
  `maia.attention.seen.${workspaceId}`;

/** The last look at a Workspace in this browser; none before the first. */
export const readSeen = (workspaceId: string) =>
  Effect.map(readKey(seenKey(workspaceId)), decodeStoredSeen);

/** Keeps a look at a Workspace in this browser. */
export const writeSeen = (workspaceId: string, seen: Seen) =>
  writeKey(seenKey(workspaceId), encodeSeen(seen));

/** Adds marks to the last look, so the Sessions they name read as seen. */
export const markSeen = (workspaceId: string, marks: Seen) =>
  Effect.flatMap(readSeen(workspaceId), (before) =>
    writeSeen(workspaceId, { ...before, ...marks }),
  );
