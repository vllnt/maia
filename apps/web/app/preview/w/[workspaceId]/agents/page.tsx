import type { Metadata } from "next";

import { LiveAgents } from "../../../../../src/preview-shell/frame-pages";

export const metadata: Metadata = { title: "Agents" };

type WorkspaceParameters = { readonly workspaceId: string };

/** Every Agent of the Workspace, both kinds, as a table. */
const AgentsPage = async ({
  params,
}: {
  readonly params: Promise<WorkspaceParameters>;
}) => {
  const { workspaceId } = await params;
  return <LiveAgents workspaceId={workspaceId} />;
};

export default AgentsPage;
