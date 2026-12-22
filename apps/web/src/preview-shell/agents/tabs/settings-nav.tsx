"use client";

import {
  Activity,
  BarChart3,
  CalendarClock,
  type LucideIcon,
  SlidersHorizontal,
} from "lucide-react";

import { useSearchParameter } from "../../navigation";
import { SidebarGroup, SidebarLink, SidebarPanel } from "../../rail";
import { agentChatHrefOf } from "../model";

import {
  AGENT_SETTINGS_TABS,
  AGENT_TAB_PARAMETER,
  type AgentSettingsTab,
  agentTabHrefOf,
  agentTabOf,
} from "./tabs";

const ICONS: Readonly<Record<AgentSettingsTab, LucideIcon>> = {
  activity: Activity,
  configuration: SlidersHorizontal,
  routines: CalendarClock,
  usage: BarChart3,
};

/**
 * The sidebar on an Agent's settings page: "← Back to ‹Agent›" (its chat),
 * then the page's parts with the one the address names marked.
 */
export const AgentSettingsSidebar = ({
  agentId,
  agentName,
  workspaceId,
}: {
  readonly agentId: string;
  readonly agentName: string;
  readonly workspaceId: string;
}) => {
  const tab = agentTabOf(useSearchParameter(AGENT_TAB_PARAMETER));
  return (
    <SidebarPanel
      back={{
        href: agentChatHrefOf(workspaceId, agentId),
        label: `Back to ${agentName}`,
      }}
      label="Agent settings"
    >
      <SidebarGroup id="agent-settings" title={`${agentName} settings`}>
        {AGENT_SETTINGS_TABS.map(({ id, label }) => (
          <SidebarLink
            current={id === tab}
            href={agentTabHrefOf(workspaceId, agentId, id)}
            icon={ICONS[id]}
            key={id}
            label={label}
          />
        ))}
      </SidebarGroup>
    </SidebarPanel>
  );
};
