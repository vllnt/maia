import type { PreviewData } from "../../..";
import {
  type Directory,
  mentionCatalogOf,
  type MentionTarget,
  NODE_DIRECTORY,
  type Viewer,
  viewerOf,
} from "../../../mentions";
import { agentPrincipalOf, type Principal } from "../../../people";
import { agentPresenceOf } from "../../../presence";

/**
 * What the conversation needs to know about the other people and Agents of
 * its Workspace: what a mention can name, who is who, and who is looking.
 * The Node's Agents and its one operator: the Node has no person
 * principals, access or presence yet (R-MP1, R-MP3, R-MP4, R-MP6).
 */
export type MentionSource = {
  /** Everything a mention can name before the access check: the transcript's chips read it and show "Restricted" once the viewer lost access. */
  readonly candidates: readonly MentionTarget[];
  /** The faces of the Workspace's people and Agents, for authors and replies. */
  readonly principals: readonly Principal[];
  /** The Project the person is in: its items rank first. */
  readonly projectId?: string;
  readonly viewer: Viewer;
};

/** The Projects' own managers are Agents the roster does not list: add their faces. */
const managersOf = (data: PreviewData, known: readonly Principal[]) =>
  data.projects
    .flatMap(({ agents }) => agents ?? [])
    .filter(({ id }) => !known.some((principal) => principal.id === id))
    .map(agentPrincipalOf);

/**
 * The mention source of a Workspace's data; absent when the data names no
 * Workspace. `directory` says who is in each Workspace and who may open
 * what: the Node's (the operator, the Agents, open Projects) by default.
 */
export const mentionSourceOf = (
  data: PreviewData,
  projectId?: string,
  directory: Directory = NODE_DIRECTORY,
): MentionSource | undefined => {
  const { agents = [], assistant, workspaceId, workspaces } = data;
  if (workspaceId === undefined) return undefined;
  const roster = directory.rosterOf(workspaceId, [
    ...(assistant === undefined ? [] : [assistant]),
    ...agents,
  ]);
  return {
    candidates: mentionCatalogOf({ data, directory, roster, workspaceId }),
    principals: [...roster.principals, ...managersOf(data, roster.principals)],
    ...(projectId === undefined ? {} : { projectId }),
    viewer: viewerOf(roster.viewerId, [
      roster,
      ...(workspaces ?? [])
        .filter(({ id }) => id !== workspaceId)
        .map(({ id }) => directory.rosterOf(id, [])),
    ]),
  };
};

/** The people and Agents the "Here now" strip considers; absent when the data names no Workspace. */
export const presenceOf = (
  data: PreviewData,
  projectId?: string,
): readonly Principal[] | undefined =>
  data.workspaceId === undefined ? undefined : agentPresenceOf(data, projectId);
