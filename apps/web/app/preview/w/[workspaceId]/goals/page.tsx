import type { Metadata } from "next";

import { LiveGoals } from "../../../../../src/preview-shell/frame-pages";

export const metadata: Metadata = { title: "Goals" };

type WorkspaceParameters = { readonly workspaceId: string };

/**
 * The organisation's goals, as a list or a board; `?new=1` focuses the
 * new-goal line and `?project=<id>` opens scoped to one Project.
 */
const GoalsPage = async ({
  params,
  searchParams,
}: {
  readonly params: Promise<WorkspaceParameters>;
  readonly searchParams: Promise<{
    readonly new?: string;
    readonly project?: string;
  }>;
}) => {
  const { workspaceId } = await params;
  const query = await searchParams;
  return (
    <LiveGoals
      creating={query.new === "1"}
      {...(query.project === undefined
        ? {}
        : { initialProject: query.project })}
      workspaceId={workspaceId}
    />
  );
};

export default GoalsPage;
