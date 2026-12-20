import { useMemo } from "react";

import type { Option } from "effect";

import type { Fault } from "../../../connection";
import { type LiveSource, useLiveSource } from "../../../host";
import type {
  SectionCounts,
  SettingsData,
} from "../../../preview-shell/settings";
import {
  type LiveSnapshot,
  readSettings,
  SETTINGS_PACE,
  settingsDataOf,
  type SettingsReading,
  workspacesOf,
} from "../..";

import { answerOf, readingWhen } from "./follow";

/**
 * The settings read every 30 seconds while `open` holds. The call builds the
 * source, never the module's load: this module loads inside the shell-data
 * index's import cycle, before `SETTINGS_PACE` and `readSettings` exist.
 */
export const settingsSourceOf = (
  open: boolean,
): LiveSource<Option.Option<SettingsReading>, Fault> =>
  readingWhen(
    { ...SETTINGS_PACE, onDefect: "offline", read: readSettings },
    open,
  );

/**
 * The Node's settings while a Settings page is open: the parts side by side
 * in one pass. The last answer stays until the next.
 */
export const useSettingsReads = (open: boolean) =>
  answerOf(useLiveSource(useMemo(() => settingsSourceOf(open), [open])));

/** Settings from the Node's last settings read and the snapshot, for one Workspace. */
export const settingsOf = (
  reading: SettingsReading,
  live: LiveSnapshot,
  {
    counts,
    workspaceId,
  }: {
    readonly counts: SectionCounts;
    readonly workspaceId: string;
  },
): SettingsData => {
  const workspaces = workspacesOf(live);
  const ids = new Set(
    workspaces.find(({ id }) => id === workspaceId)?.projectIds ?? [],
  );
  return settingsDataOf(reading, {
    counts,
    now: live.readAt,
    projects: live.projects.filter(({ id }) => ids.has(id)),
    ...(live.usage === undefined ? {} : { usage: live.usage }),
    workspaceId,
    workspaces: workspaces.map(({ id, name }) => ({ id, name })),
  });
};
