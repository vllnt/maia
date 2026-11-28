/**
 * Pure rules of the Agents views: which Agents a Project sees, the filters
 * and the create form's checks (the protocol's bounds).
 */

import type {
  AgentDraft,
  AgentDraftErrors,
  AgentEntry,
  AgentScopeFilter,
} from "./model";

import type { AgentRow, AgentScope, PickerExecutor, PreviewData } from "..";

/** The protocol's display-name bound. */
export const MAX_AGENT_NAME_CHARACTERS = 128;
/** The protocol's instruction bound (`MAX_AGENT_INSTRUCTION_BYTES`). */
export const MAX_AGENT_INSTRUCTION_BYTES = 16_384;

const utf8 = new TextEncoder();

/** A Project's own Agents and the Workspace Agents linked to it. */
export const worksIn = (scope: AgentScope, projectId: string) =>
  scope.kind === "project"
    ? scope.projectId === projectId
    : scope.projectIds.includes(projectId);

/** The scope pill: `Workspace`, or the owning Project's name. */
export const scopeLabelOf = (
  scope: AgentScope,
  projects: readonly { readonly id: string; readonly name: string }[],
) =>
  scope.kind === "workspace"
    ? "Workspace"
    : (projects.find(({ id }) => id === scope.projectId)?.name ?? "Project");

export type AgentFilter = {
  /** Keep the Agents that work in this Project. */
  readonly projectId?: string;
  readonly query?: string;
  readonly scope: AgentScopeFilter;
};

/** The live Agents the filter keeps, Workspace Agents first, then by name. */
export const filterAgents = (
  agents: readonly AgentEntry[],
  filter: AgentFilter,
): readonly AgentEntry[] => {
  const query = filter.query?.trim().toLowerCase() ?? "";
  return agents
    .filter(
      (agent) =>
        (filter.scope === "all" || agent.scope.kind === filter.scope) &&
        (filter.projectId === undefined ||
          worksIn(agent.scope, filter.projectId)) &&
        (query === "" || agent.name.toLowerCase().includes(query)),
    )
    .sort(
      (a, b) =>
        Number(a.scope.kind === "project") -
          Number(b.scope.kind === "project") || a.name.localeCompare(b.name),
    );
};

/** The count of live Agents behind each scope chip. */
export const scopeCountsOf = (agents: readonly AgentEntry[]) => {
  return {
    all: agents.length,
    project: agents.filter((agent) => agent.scope.kind === "project").length,
    workspace: agents.filter((agent) => agent.scope.kind === "workspace")
      .length,
  };
};

/** The friendly name of an executor id; the id itself when the options do not know it. */
export const executorLabelOf = (
  executors: readonly PickerExecutor[],
  id: string,
) => executors.find((executor) => executor.id === id)?.label ?? id;

const nameErrorOf = (name: string): string | undefined => {
  if (name === "") return "Give the Agent a name.";
  if (name.length > MAX_AGENT_NAME_CHARACTERS)
    return `Keep the name to ${String(MAX_AGENT_NAME_CHARACTERS)} characters.`;
  return undefined;
};

const instructionErrorOf = (instruction: string): string | undefined => {
  const bytes = utf8.encode(instruction).byteLength;
  if (instruction.trim() === "") return "Say what the Agent does.";
  if (bytes > MAX_AGENT_INSTRUCTION_BYTES)
    return `The instruction is ${String(bytes)} bytes; the limit is ${String(MAX_AGENT_INSTRUCTION_BYTES)}.`;
  return undefined;
};

/** The create form's errors; an empty object means the draft can become an Agent. */
export const draftErrorsOf = (
  draft: AgentDraft,
  executors: readonly PickerExecutor[],
): AgentDraftErrors => {
  const name = nameErrorOf(draft.name.trim());
  const instruction = instructionErrorOf(draft.instruction);
  return {
    ...(name === undefined ? {} : { name }),
    ...(instruction === undefined ? {} : { instruction }),
    ...(executors.some(({ id }) => id === draft.executor)
      ? {}
      : { executor: "Pick an executor." }),
  };
};

/** The model and effort a draft keeps after its executor changes: the first ones that executor offers. */
export const withExecutor = (
  draft: AgentDraft,
  executor: PickerExecutor,
): AgentDraft => ({
  ...draft,
  effort: executor.efforts.includes(draft.effort ?? "")
    ? draft.effort
    : executor.efforts[0],
  executor: executor.id,
  model: executor.models.includes(draft.model ?? "")
    ? draft.model
    : executor.models[0],
});

/** The goal an Agent's Session holds now; undefined while it holds none. */
export const currentGoalOf = (
  goals: readonly {
    readonly assigneeId?: string;
    readonly state: string;
    readonly title: string;
  }[],
  agentId: string,
) =>
  goals.find((goal) => goal.assigneeId === agentId && goal.state === "claimed")
    ?.title;

/** An Agent's settings page (`w/[ws]/agents/[agentId]/settings`). */
export const agentSettingsHrefOf = (workspaceId: string, agentId: string) =>
  `/preview/w/${encodeURIComponent(workspaceId)}/agents/${encodeURIComponent(agentId)}/settings`;

/** An Agent's chat (`w/[ws]/agents/[agentId]`). */
export const agentChatHrefOf = (workspaceId: string, agentId: string) =>
  `/preview/w/${encodeURIComponent(workspaceId)}/agents/${encodeURIComponent(agentId)}`;

/** A row with the name the Agent list holds: the Node's, or its answer to a rename confirmed here. */
const listedRow = (
  byId: ReadonlyMap<string, AgentEntry>,
  row: AgentRow,
): AgentRow => {
  const entry = byId.get(row.id);
  if (entry === undefined) return row;
  const { effort, executor, model } = entry.detail;
  return {
    ...row,
    name: entry.name,
    setup: {
      ...(effort === undefined ? {} : { effort }),
      executor,
      ...(model === undefined ? {} : { model }),
    },
  };
};

/**
 * The Workspace's data with the Agent list's names applied, so a rename the
 * Node confirmed reads the same in the rail, the panel and the chats before
 * the next read. Nothing joins or leaves the data here.
 */
export const withAgentList = (
  data: PreviewData,
  agents: readonly AgentEntry[],
): PreviewData => {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const rows = (list: readonly AgentRow[] | undefined) =>
    list === undefined
      ? {}
      : { agents: list.map((row) => listedRow(byId, row)) };
  const { assistant, ...rest } = data;
  return {
    ...rest,
    ...(assistant === undefined
      ? {}
      : { assistant: listedRow(byId, assistant) }),
    ...rows(data.agents),
    projects: data.projects.map((project) => ({
      ...project,
      ...rows(project.agents),
    })),
  };
};
