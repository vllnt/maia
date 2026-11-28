import type { Metadata } from "next";

import { ChatView } from "../../../../../../src/preview-shell/frame-pages";

type AgentParameters = {
  readonly agentId: string;
  readonly workspaceId: string;
};

export const metadata: Metadata = { title: "Agent" };

/** A full-page chat with an Agent's home Session; an Agent with none starts with the first message. */
const AgentPage = async ({
  params,
}: {
  readonly params: Promise<AgentParameters>;
}) => {
  const { agentId, workspaceId } = await params;
  return <ChatView route={{ agentId, kind: "agent", workspaceId }} />;
};

export default AgentPage;
