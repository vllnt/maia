import { WorkspaceHome } from "../../../../src/preview-shell/workspace-home";

type WorkspaceParameters = { readonly workspaceId: string };

/**
 * A Workspace's home: every Session of its Projects (and those in no
 * Project) as one list in status groups, so one person runs them all from
 * here. A Project's manager chat stays on the Project's page.
 */
const WorkspacePage = async ({
  params,
}: {
  readonly params: Promise<WorkspaceParameters>;
}) => {
  const { workspaceId } = await params;
  return <WorkspaceHome workspaceId={workspaceId} />;
};

export default WorkspacePage;
