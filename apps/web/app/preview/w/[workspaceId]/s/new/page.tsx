import type { Metadata } from "next";

import { ChatView } from "../../../../../../src/preview-shell/frame-pages";

export const metadata: Metadata = { title: "New Session" };

type WorkspaceParameters = { readonly workspaceId: string };

/** An empty full-page Session in no Project, the composer focused; the first message starts it. */
const NewLooseSessionPage = async ({
  params,
}: {
  readonly params: Promise<WorkspaceParameters>;
}) => {
  const { workspaceId } = await params;
  return <ChatView route={{ kind: "new-loose", workspaceId }} />;
};

export default NewLooseSessionPage;
