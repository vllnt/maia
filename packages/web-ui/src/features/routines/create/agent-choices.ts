/** The Agents a person can choose, by identifier and name, and whether the Node could not list them. */
export type AgentChoices = {
  readonly agents: readonly { readonly id: string; readonly name: string }[];
  readonly failed: boolean;
};

export type ProjectAgents = AgentChoices & { readonly projectId: string };

/** The choices while the Node has not answered: none, and no failure to report. */
export const NO_CHOICES: AgentChoices = { agents: [], failed: false };
