import type { Metadata } from "next";

import { LiveRoutines } from "../../../../../src/preview-shell/frame-pages";

export const metadata: Metadata = { title: "Routines" };

type WorkspaceParameters = { readonly workspaceId: string };

/** The Workspace's Routines: Scheduled (Active, Paused) and Run history. */
const RoutinesPage = async ({
  params,
}: {
  readonly params: Promise<WorkspaceParameters>;
}) => {
  const { workspaceId } = await params;
  return <LiveRoutines workspaceId={workspaceId} />;
};

export default RoutinesPage;
