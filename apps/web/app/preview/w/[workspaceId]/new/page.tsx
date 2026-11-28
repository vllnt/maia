import type { Metadata } from "next";

import { LiveNewSession } from "../../../../../src/preview-shell/frame-pages";

export const metadata: Metadata = { title: "New Session" };

type WorkspaceParameters = { readonly workspaceId: string };

/** New Session, step 1: in which Project (the launcher offers the same list). */
const NewSessionPage = async ({
  params,
}: {
  readonly params: Promise<WorkspaceParameters>;
}) => {
  const { workspaceId } = await params;
  return <LiveNewSession workspaceId={workspaceId} />;
};

export default NewSessionPage;
