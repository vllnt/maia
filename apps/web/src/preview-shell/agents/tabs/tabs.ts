import { agentSettingsHrefOf } from "../model";

/** The parts of an Agent's settings page; the sidebar lists them. */
export type AgentSettingsTab =
  "activity" | "configuration" | "routines" | "usage";

export const AGENT_SETTINGS_TABS: readonly {
  readonly id: AgentSettingsTab;
  readonly label: string;
}[] = [
  { id: "configuration", label: "Configuration" },
  { id: "routines", label: "Routines" },
  { id: "activity", label: "Activity" },
  { id: "usage", label: "Usage" },
];

/** The search parameter that names the part shown. */
export const AGENT_TAB_PARAMETER = "tab";

/** The part a `?tab=` value names; Configuration for anything else. */
export const agentTabOf = (value?: string): AgentSettingsTab =>
  AGENT_SETTINGS_TABS.find(({ id }) => id === value)?.id ?? "configuration";

/** The address of one part of an Agent's settings; Configuration is the bare page. */
export const agentTabHrefOf = (
  workspaceId: string,
  agentId: string,
  tab: AgentSettingsTab,
) => {
  const base = agentSettingsHrefOf(workspaceId, agentId);
  return tab === "configuration"
    ? base
    : `${base}?${AGENT_TAB_PARAMETER}=${tab}`;
};
