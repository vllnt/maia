/**
 * Who is in a Workspace and who may open what. The Node tells no people
 * apart and keeps no per-Project access yet (G07, R-MP3): its directory
 * holds the operator and the Agents, and opens every Project it lists to
 * the Workspace's members. A directory that knows more is an input.
 */

import type { AgentRow, Project } from "../..";
import { type Roster, rosterOf } from "../../people";

import type { ProjectAccess } from "./model";

export type Directory = {
  /** Who may open a Project. */
  readonly accessOf: (workspaceId: string, projectId: string) => ProjectAccess;
  /** Projects the viewer may not open: named so a chip reads Restricted, never listed. */
  readonly hiddenProjectsOf: (workspaceId: string) => readonly Project[];
  /** A Workspace's people, Teams and the Agents given. */
  readonly rosterOf: (
    workspaceId: string,
    agents: readonly AgentRow[],
  ) => Roster;
};

/** Who may open a Project: the Workspace's members, until the Node keeps access. */
export const projectAccessOf = (
  _workspaceId: string,
  projectId: string,
): ProjectAccess => ({ id: projectId, memberIds: [], visibility: "workspace" });

/** The Node's directory today: the operator, the Agents and open Projects. */
export const NODE_DIRECTORY: Directory = {
  accessOf: projectAccessOf,
  hiddenProjectsOf: () => [],
  rosterOf,
};
