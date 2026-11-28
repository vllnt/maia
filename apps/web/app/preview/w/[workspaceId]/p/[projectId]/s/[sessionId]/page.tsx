import type { Metadata } from "next";

import { ChatView } from "../../../../../../../../src/preview-shell/frame-pages";

type SessionParameters = {
  readonly projectId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
};

export const metadata: Metadata = { title: "Session" };

/** A child Session full page, with a way back to the manager; the chat says when the Node has no such Session. */
const SessionPage = async ({
  params,
}: {
  readonly params: Promise<SessionParameters>;
}) => {
  const { projectId, sessionId, workspaceId } = await params;
  return (
    <ChatView route={{ kind: "session", projectId, sessionId, workspaceId }} />
  );
};

export default SessionPage;
