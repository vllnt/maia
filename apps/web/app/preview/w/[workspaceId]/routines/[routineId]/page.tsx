import type { Metadata } from "next";

import { LiveRoutine } from "../../../../../../src/preview-shell/frame-pages";

type RoutineParameters = {
  readonly routineId: string;
  readonly workspaceId: string;
};

export const metadata: Metadata = { title: "Routine" };

/** One Routine: its schedule, state and runs. */
const RoutinePage = async ({
  params,
}: {
  readonly params: Promise<RoutineParameters>;
}) => {
  const { routineId } = await params;
  return <LiveRoutine routineId={routineId} />;
};

export default RoutinePage;
