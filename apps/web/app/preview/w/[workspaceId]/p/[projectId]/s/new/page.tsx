import type { Metadata } from "next";

import { ChatView } from "../../../../../../../../src/preview-shell/frame-pages";

export const metadata: Metadata = { title: "New Session" };

type ProjectParameters = {
  readonly projectId: string;
  readonly workspaceId: string;
};

/** An empty full-page Session, the composer focused; the first message starts it. */
const NewProjectSessionPage = async ({
  params,
}: {
  readonly params: Promise<ProjectParameters>;
}) => {
  const { projectId, workspaceId } = await params;
  return <ChatView route={{ kind: "new-session", projectId, workspaceId }} />;
};

export default NewProjectSessionPage;
