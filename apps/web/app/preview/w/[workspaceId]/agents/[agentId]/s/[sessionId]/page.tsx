import type { Metadata } from "next";

import { ChatView } from "../../../../../../../../src/preview-shell/frame-pages";

type Parameters_ = {
  readonly agentId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
};

export const metadata: Metadata = { title: "Session" };

/** A Session an Agent started, full page, with a way back to the Agent's chat. */
const AgentSessionPage = async ({
  params,
}: {
  readonly params: Promise<Parameters_>;
}) => {
  const { agentId, sessionId, workspaceId } = await params;
  return (
    <ChatView route={{ agentId, kind: "agent", sessionId, workspaceId }} />
  );
};

export default AgentSessionPage;
