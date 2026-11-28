import { ProjectRoutinesRedirect } from "../../../../../../../src/preview-shell/frame-pages";

type ProjectParameters = {
  readonly projectId: string;
  readonly workspaceId: string;
};

/** A Project's Routines live on its Home: this address moves there, to its Routines. */
const ProjectRoutinesPage = async ({
  params,
}: {
  readonly params: Promise<ProjectParameters>;
}) => {
  const { projectId, workspaceId } = await params;
  return (
    <ProjectRoutinesRedirect projectId={projectId} workspaceId={workspaceId} />
  );
};

export default ProjectRoutinesPage;
