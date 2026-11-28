import type { Metadata } from "next";

import { LiveRoutine } from "../../../../../../../../src/preview-shell/frame-pages";

type RoutineParameters = {
  readonly projectId: string;
  readonly routineId: string;
  readonly workspaceId: string;
};

export const metadata: Metadata = { title: "Routine" };

/** One Routine of a Project: its schedule, state and runs. */
const ProjectRoutinePage = async ({
  params,
}: {
  readonly params: Promise<RoutineParameters>;
}) => {
  const { projectId, routineId, workspaceId } = await params;
  return (
    <LiveRoutine
      projectId={projectId}
      routineId={routineId}
      workspaceId={workspaceId}
    />
  );
};

export default ProjectRoutinePage;
