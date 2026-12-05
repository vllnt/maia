import type { AgentRecord, Session } from "@maiaos/sdk";
import { MAX_LIST_PAGES } from "@maiaos/sdk/browser/effect";

import type { UsageLevel } from "../../preview-shell/usage-slot";
import { type SessionEntry, titleOf } from "../../session-state";
import { SESSION_PAGE_SIZE } from "../../sessions";

import type { LevelUsage, SetLevel } from "./level";
import { SESSION_SET_BOUND, type UsageSession } from "./read";
import { tooManyGap, unlistedGap } from "./view";

/**
 * What the levels resolve against: the parts of the shell's snapshot of the
 * Node that name Sessions, Agents, Projects and Workspaces.
 */
export type UsageSnapshot = {
  readonly agents?: readonly AgentRecord[];
  /** Each Project's Sessions, by Project id, up to the pages the shell reads. */
  readonly byProject: ReadonlyMap<string, readonly SessionEntry[]>;
  /** The lists past the pages the shell reads: the Projects whose Sessions run on. */
  readonly more?: { readonly sessions?: ReadonlySet<string> };
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly workspaces: readonly {
    readonly id: string;
    readonly projectIds: readonly string[];
  }[];
};

/** The fields of a Session the usage reads depend on. */
export const usageSessionOf = ({
  executor,
  id,
  projectId,
}: Session): UsageSession => ({
  ...(executor === undefined ? {} : { executor }),
  id,
  projectId,
});

const entriesOf = (live: UsageSnapshot): readonly SessionEntry[] =>
  [...live.byProject.values()].flat();

/** Whether the snapshot holds every Session of the Projects `projectIds`: the page read each to its last page. */
const listedIn = (live: UsageSnapshot, projectIds: readonly string[]) =>
  projectIds.every(
    (id) => live.byProject.has(id) && live.more?.sessions?.has(id) !== true,
  );

const notListed = (title: string, body: string): LevelUsage => ({
  gap: { body, title },
  kind: "missing",
});

/** The gap of a set the page cannot read whole: a page of the list past its end, or past the bound. */
const unreadable = (
  level: SetLevel,
  count: number,
  listed: boolean,
): LevelUsage | undefined => {
  if (!listed)
    return {
      gap: unlistedGap(level, SESSION_PAGE_SIZE * MAX_LIST_PAGES),
      kind: "missing",
    };
  return count > SESSION_SET_BOUND
    ? { gap: tooManyGap(level, count, SESSION_SET_BOUND), kind: "missing" }
    : undefined;
};

/** A set of entries as the panel reads it, named by the snapshot's titles and Projects. */
const setOf = (
  live: UsageSnapshot,
  level: SetLevel,
  {
    entries,
    listed,
  }: { readonly entries: readonly SessionEntry[]; readonly listed: boolean },
): LevelUsage => {
  const titles = new Map(
    entries.map((entry) => [entry.session.id, titleOf(entry)]),
  );
  const projects = new Map(live.projects.map(({ id, name }) => [id, name]));
  return (
    unreadable(level, entries.length, listed) ?? {
      kind: "set",
      level,
      names: {
        project: (id) => projects.get(id) ?? id,
        session: (id) => titles.get(id) ?? id,
      },
      sessions: entries.map(({ session }) => usageSessionOf(session)),
    }
  );
};

/** An Agent's Sessions: its home Session and the Sessions that one started. */
const agentUsageOf = (live: UsageSnapshot, agentId: string): LevelUsage => {
  const agent = live.agents?.find(({ id }) => id === agentId);
  if (agent === undefined)
    return notListed(
      "No usage for this Agent",
      "The Node's Agent list does not hold this Agent.",
    );
  const home = agent.spec.homeSessionId;
  const entries = entriesOf(live).filter(
    ({ session }) =>
      home !== undefined &&
      (session.id === home || session.parentSessionId === home),
  );
  // A child may sit in another Project, so every list must be whole.
  return setOf(live, "Agent", {
    entries,
    listed: listedIn(
      live,
      live.projects.map(({ id }) => id),
    ),
  });
};

const sessionUsageOf = (live: UsageSnapshot, sessionId: string): LevelUsage => {
  const entry = entriesOf(live).find(({ session }) => session.id === sessionId);
  return entry === undefined
    ? notListed(
        "No usage for this Session",
        "The Node's Session list does not hold this Session.",
      )
    : { kind: "session", session: usageSessionOf(entry.session) };
};

const projectUsageOf = (live: UsageSnapshot, projectId: string): LevelUsage => {
  const entries = live.byProject.get(projectId);
  return entries === undefined
    ? notListed(
        "No usage for this Project",
        "The Node's Project list does not hold this Project.",
      )
    : setOf(live, "Project", { entries, listed: listedIn(live, [projectId]) });
};

const workspaceUsageOf = (
  live: UsageSnapshot,
  workspaceId: string,
): LevelUsage => {
  const workspace = live.workspaces.find(({ id }) => id === workspaceId);
  if (workspace === undefined)
    return notListed(
      "No usage for this Workspace",
      "The Node's Workspace list does not hold this Workspace.",
    );
  return setOf(live, "Workspace", {
    entries: workspace.projectIds.flatMap((id) => live.byProject.get(id) ?? []),
    listed: listedIn(live, workspace.projectIds),
  });
};

/** What the usage view of `level` reads, from the shell's last snapshot of the Node. */
export const levelUsageOf = (
  live: UsageSnapshot,
  level: UsageLevel,
): LevelUsage => {
  switch (level.kind) {
    case "agent":
      return agentUsageOf(live, level.agentId);
    case "project":
      return projectUsageOf(live, level.projectId);
    case "session":
      return sessionUsageOf(live, level.sessionId);
    case "workspace":
      return workspaceUsageOf(live, level.workspaceId);
  }
};
