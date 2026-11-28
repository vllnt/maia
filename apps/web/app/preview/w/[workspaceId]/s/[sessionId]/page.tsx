import type { Metadata } from "next";

import { ChatView } from "../../../../../../src/preview-shell/frame-pages";

type SessionParameters = {
  readonly sessionId: string;
  readonly workspaceId: string;
};

export const metadata: Metadata = { title: "Session" };

/** A Session in no Project, full page; the chat says when the Node has no such Session. */
const LooseSessionPage = async ({
  params,
}: {
  readonly params: Promise<SessionParameters>;
}) => {
  const { sessionId, workspaceId } = await params;
  return <ChatView route={{ kind: "loose-session", sessionId, workspaceId }} />;
};

export default LooseSessionPage;
