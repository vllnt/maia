import type { OrchestrationRun, OrchestrationRunListResult } from "@maiaos/sdk";

export type CliRunListItem = {
  readonly dispatchTaskId: OrchestrationRun["dispatchTaskId"];
  readonly id: OrchestrationRun["id"];
  readonly revision: OrchestrationRun["revision"];
  readonly rootTaskId: OrchestrationRun["rootTaskId"];
  readonly state: OrchestrationRun["state"];
  readonly terminalId: OrchestrationRun["terminalId"];
};

export type CliRunListResult = {
  readonly command: "run.list";
  readonly count: number;
  readonly items: readonly CliRunListItem[];
  readonly nextCursor?: OrchestrationRunListResult["nextCursor"];
  readonly workspaceId: OrchestrationRun["workspaceId"];
};

export const projectRunListItem = (run: OrchestrationRun): CliRunListItem => ({
  dispatchTaskId: run.dispatchTaskId,
  id: run.id,
  revision: run.revision,
  rootTaskId: run.rootTaskId,
  state: run.state,
  terminalId: run.terminalId,
});

export const projectRunListResult = (
  value: OrchestrationRunListResult,
  workspaceId: OrchestrationRun["workspaceId"],
): CliRunListResult => ({
  command: "run.list",
  count: value.items.length,
  items: value.items.map(projectRunListItem),
  ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
  workspaceId: value.items[0]?.workspaceId ?? workspaceId,
});
