/**
 * Who is in a Project chat or a Session, as far as the Node tells: its
 * Agents, with the state their home Sessions show. The Node keeps no
 * presence of people yet, so the list names no person.
 */

import { agentPrincipalOf, type Principal } from "../people";

import type { AgentRow, PreviewData } from "..";

const worksIn = (agent: AgentRow, projectId?: string) =>
  projectId === undefined ||
  (agent.scope.kind === "project"
    ? agent.scope.projectId === projectId
    : agent.scope.projectIds.includes(projectId));

/** The Agents the strip considers in a Workspace, a Project or one of its Sessions. */
export const agentPresenceOf = (
  data: PreviewData,
  projectId?: string,
): readonly Principal[] => {
  const agents = [
    ...(data.assistant === undefined ? [] : [data.assistant]),
    ...(data.agents ?? []),
    ...data.projects.flatMap(({ agents: own }) => own ?? []),
  ];
  const unique = [
    ...new Map(agents.map((agent) => [agent.id, agent])).values(),
  ];
  return unique
    .filter((agent) => worksIn(agent, projectId))
    .map(agentPrincipalOf);
};
