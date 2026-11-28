import { ChatView } from "../../../../../../src/preview-shell/frame-pages";

type ProjectParameters = {
  readonly projectId: string;
  readonly workspaceId: string;
};

/**
 * A Project's page: its chat with the manager in the centre, from which the
 * person runs the Project. The right panel's tab (`?panel=`) never remounts it.
 */
const ProjectPage = async ({
  params,
}: {
  readonly params: Promise<ProjectParameters>;
}) => {
  const { projectId, workspaceId } = await params;
  return (
    <ChatView
      route={{ kind: "project", projectId, view: "home", workspaceId }}
    />
  );
};

export default ProjectPage;
