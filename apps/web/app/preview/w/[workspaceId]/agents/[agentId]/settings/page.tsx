import type { Metadata } from "next";

import { LiveAgentSettings } from "../../../../../../../src/preview-shell/frame-pages";

type AgentParameters = {
  readonly agentId: string;
  readonly workspaceId: string;
};

export const metadata: Metadata = { title: "Agent settings" };

/** An Agent's settings page: its configuration, Routines and the Sessions it started. */
const AgentSettingsPage = async ({
  params,
}: {
  readonly params: Promise<AgentParameters>;
}) => {
  const { agentId, workspaceId } = await params;
  return <LiveAgentSettings agentId={agentId} workspaceId={workspaceId} />;
};

export default AgentSettingsPage;
