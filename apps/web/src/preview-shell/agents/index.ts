export type {
  AgentDetail,
  AgentDraft,
  AgentEntry,
  AgentScopeFilter,
} from "./model";
export { agentChange, type AgentRequest } from "./model";
export { agentExecutorsOf } from "./model";
export { NewAgentSheet } from "./model";
export {
  agentChatHrefOf,
  agentSettingsHrefOf,
  draftErrorsOf,
  filterAgents,
  withAgentList,
  worksIn,
} from "./model";
export { AgentListProvider, type ConfirmedAgent, useAgentList } from "./model";
export type { ProjectAgentsSectionProps } from "./tabs";
export type { AgentSettingsProps } from "./tabs";
export type { WorkspaceAgentsProps } from "./tabs";
export type { AgentSettingsTab } from "./tabs";
export { ProjectAgentsSection } from "./tabs";
export { AgentSettings } from "./tabs";
export { AgentSettingsSidebar } from "./tabs";
export { WorkspaceAgents } from "./tabs";
export { AGENT_TAB_PARAMETER, agentTabOf } from "./tabs";
