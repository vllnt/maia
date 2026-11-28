import type { Metadata } from "next";

import { GoalPage as GoalView } from "../../../../../../src/preview-shell/goals";

type GoalParameters = { readonly goalId: string; readonly workspaceId: string };

export const metadata: Metadata = { title: "Goal" };

/** A goal's full page: a reload or a shared link of a drawer's URL lands here; the detail says when the goal does not exist. */
const GoalPage = async ({
  params,
}: {
  readonly params: Promise<GoalParameters>;
}) => {
  const { goalId, workspaceId } = await params;
  return <GoalView goalId={goalId} workspaceId={workspaceId} />;
};

export default GoalPage;
