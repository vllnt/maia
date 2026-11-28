import { GoalDrawer } from "../../../../../../../src/preview-shell/frame-pages";
import { GoalDetailPanel } from "../../../../../../../src/preview-shell/goals";

type GoalParameters = { readonly goalId: string; readonly workspaceId: string };

/**
 * A goal opened from a list: its detail in a drawer over the list
 * (intercepted route). A goal added in this tab lives in the browser's
 * board alone, so the drawer never 404s; the detail says when a goal no
 * longer exists.
 */
const GoalDrawerPage = async ({
  params,
}: {
  readonly params: Promise<GoalParameters>;
}) => {
  const { goalId, workspaceId } = await params;
  return (
    <GoalDrawer title="Goal">
      <GoalDetailPanel goalId={goalId} workspaceId={workspaceId} />
    </GoalDrawer>
  );
};

export default GoalDrawerPage;
