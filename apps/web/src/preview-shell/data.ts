/**
 * The shell's empty base and its Workspace lookups. Workspaces are the
 * Node's containers; a Node with none shows one Workspace standing for the
 * Node, under a stable route id. Every part of `PreviewData` starts empty and
 * fills with what the Node answers and nothing else (`src/shell-data`).
 */

import type { PreviewData, Workspace } from "./model";

/** The route id of the Workspace that stands for the signed-in Node; `/preview` opens it. */
export const DEFAULT_WORKSPACE_ID = "node";

/** The Workspace's name when the Node gives none. */
export const DEFAULT_WORKSPACE_NAME = "Workspace";

/** The one Workspace, by route id; `undefined` for any other id. */
export const workspaceOf = (
  workspaceId: string,
  name: string = DEFAULT_WORKSPACE_NAME,
): undefined | Workspace =>
  workspaceId === DEFAULT_WORKSPACE_ID
    ? { id: DEFAULT_WORKSPACE_ID, name }
    : undefined;

/** Nothing yet: no Projects, Agents, Routines, goals, usage or Workspace list. */
export const EMPTY_DATA: PreviewData = {
  conversations: {},
  picker: { effort: "", model: "" },
  projects: [],
  usage: [],
};

/** A Project of the data, by id. */
export const projectIn = (data: PreviewData, projectId: string) =>
  data.projects.find(({ id }) => id === projectId);

/** An Agent of the data, the Assistant included. */
export const agentIn = (data: PreviewData, agentId: string) =>
  [data.assistant, ...(data.agents ?? [])].find(
    (agent) => agent?.id === agentId,
  );

/** A Routine of the data, by id. */
export const routineIn = (data: PreviewData, routineId: string) =>
  data.routines?.find(({ id }) => id === routineId);
