import type { CockpitState } from "@maiaos/client-core/cockpit";

import type { BadgeTone } from "../../../ui/atoms";

export type ProjectSummary = {
  readonly attention: number;
  readonly id: string;
  readonly name: string;
  readonly running: number;
  readonly sessions: number;
};

const ACTIVE: ReadonlySet<string> = new Set([
  "running",
  "starting",
  "stopping",
]);

/** Each Project of a Workspace with its Session counts, by name. */
const emptySummaries = (state: CockpitState, workspaceId: string) =>
  new Map<string, ProjectSummary>(
    (state.index.workspaces.get(workspaceId)?.projectIds ?? []).map((id) => [
      id,
      {
        attention: 0,
        id,
        name: state.index.projects.get(id)?.name ?? id,
        running: 0,
        sessions: 0,
      },
    ]),
  );

export const summarizeProjects = (
  state: CockpitState,
  workspaceId: string,
): readonly ProjectSummary[] => {
  const flagged = new Set(state.attention.map((item) => item.sessionId));
  const empty = emptySummaries(state, workspaceId);
  const counted = [...state.index.sessions.values()].reduce(
    (counts, session) => {
      const prior = counts.get(session.projectId);
      return prior === undefined
        ? counts
        : new Map(counts).set(session.projectId, {
            ...prior,
            attention: prior.attention + (flagged.has(session.id) ? 1 : 0),
            running: prior.running + (ACTIVE.has(session.state) ? 1 : 0),
            sessions: prior.sessions + 1,
          });
    },
    empty,
  );
  return [...counted.values()].toSorted((left, right) =>
    left.name.localeCompare(right.name),
  );
};

/** A Project row's one status: what needs a person, else what runs. */
export const projectStatus = (
  summary: ProjectSummary,
): { readonly label: string; readonly tone: BadgeTone } => {
  if (summary.attention > 0)
    return {
      label: `${String(summary.attention)} need${summary.attention === 1 ? "s" : ""} attention`,
      tone: "warning",
    };
  if (summary.running > 0)
    return { label: `${String(summary.running)} running`, tone: "positive" };
  return {
    label: summary.sessions === 0 ? "No Sessions" : "Idle",
    tone: "neutral",
  };
};

/** The Workspace's totals for its statistics. */
export const workspaceTotals = (projects: readonly ProjectSummary[]) =>
  projects.reduce(
    (total, project) => ({
      attention: total.attention + project.attention,
      running: total.running + project.running,
      sessions: total.sessions + project.sessions,
    }),
    { attention: 0, running: 0, sessions: 0 },
  );
