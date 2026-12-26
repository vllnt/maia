import type {
  OrchestrationDispatchShowResult,
  OrchestrationInboxCheckResult,
  OrchestrationRunListResult,
  OrchestrationTaskListResult,
  OrchestrationTaskShowResult,
} from "@maiaos/sdk";

import { type CliIo, writeNodeResult } from "../../command-line/emit/index.js";
import type { CliNodeResult } from "../../local-node/index.js";

import {
  projectDispatchSettleResult,
  projectDispatchShowDispatch,
  projectInboxAckResult,
  projectQuestionCancelResult,
  projectQuestionOpenResult,
  projectQuestionReplyResult,
  projectRunCreateResult,
  projectRunShowResult,
} from "./compact-aggregate.js";
import { projectRunListResult } from "./compact-run-list.js";
import {
  type CliInboxCheckItem,
  type CliOrchestrationResult,
  type CliTaskListItem,
  type CliTaskShowTask,
  formatCompactOrchestration,
} from "./human.js";

type OutputContext = { readonly io: CliIo; readonly json: boolean };

const projectInboxCheckItem = (
  delivery: OrchestrationInboxCheckResult["items"][number],
): CliInboxCheckItem => ({
  body: delivery.message.body,
  deliveryId: delivery.id,
  mailboxId: delivery.mailboxId,
  sequence: delivery.sequence,
  subject: delivery.message.subject,
  type: delivery.message.type,
});

type ProjectedWriter<TValue> = (
  result: CliNodeResult<TValue>,
  context: OutputContext,
) => number;

const projectedResultWriter =
  <TValue>(
    project: (value: TValue) => CliOrchestrationResult,
  ): ProjectedWriter<TValue> =>
  (result, context) =>
    writeNodeResult(result, context, {
      toResult: project,
      toText: formatCompactOrchestration,
    });

export const writeInboxAckResult: ProjectedWriter<
  Parameters<typeof projectInboxAckResult>[0]
> = projectedResultWriter(projectInboxAckResult);

export const writeInboxCheckResult = (
  result: CliNodeResult<OrchestrationInboxCheckResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, {
    toResult: (value): CliOrchestrationResult => ({
      command: "run.inbox.check",
      count: value.items.length,
      items: value.items.map(projectInboxCheckItem),
      mailboxId: value.mailbox.id,
      mailboxRevision: value.mailbox.revision,
      owner: {
        id: value.mailbox.owner.id,
        kind: value.mailbox.owner.kind,
      },
      runId: value.mailbox.runId,
    }),
    toText: formatCompactOrchestration,
  });

const projectTaskListItem = (
  task: OrchestrationTaskListResult["items"][number],
): CliTaskListItem => ({
  clientKey: task.clientKey,
  dependencyTaskIds: task.dependencyTaskIds,
  id: task.id,
  revision: task.revision,
  state: task.state,
});

export const writeRunListResult = (
  result: CliNodeResult<OrchestrationRunListResult>,
  context: OutputContext,
  workspaceId: string,
): number =>
  writeNodeResult(result, context, {
    toResult: (value) => projectRunListResult(value, workspaceId),
    toText: formatCompactOrchestration,
  });

export const writeTaskListResult = (
  result: CliNodeResult<OrchestrationTaskListResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, {
    toResult: (value): CliOrchestrationResult => ({
      command: "run.task.list",
      count: value.items.length,
      items: value.items.map(projectTaskListItem),
      ...(value.nextCursor === undefined
        ? {}
        : { nextCursor: value.nextCursor }),
      runId: value.runId,
    }),
    toText: formatCompactOrchestration,
  });

const projectTaskShowTask = (
  task: OrchestrationTaskShowResult["task"],
): CliTaskShowTask => ({
  clientKey: task.clientKey,
  dependencyTaskIds: task.dependencyTaskIds,
  id: task.id,
  objective: task.objective,
  revision: task.revision,
  runId: task.runId,
  state: task.state,
});

export const writeTaskShowResult = (
  result: CliNodeResult<OrchestrationTaskShowResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, {
    toResult: (value): CliOrchestrationResult => ({
      command: "run.task.show",
      task: projectTaskShowTask(value.task),
    }),
    toText: formatCompactOrchestration,
  });

export const writeDispatchShowResult = (
  result: CliNodeResult<OrchestrationDispatchShowResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, {
    toResult: (value): CliOrchestrationResult => ({
      command: "run.dispatch.show",
      dispatch: projectDispatchShowDispatch(value.dispatch),
    }),
    toText: formatCompactOrchestration,
  });

export const writeRunShowResult: ProjectedWriter<
  Parameters<typeof projectRunShowResult>[0]
> = projectedResultWriter(projectRunShowResult);

export const writeRunCreateResult: ProjectedWriter<
  Parameters<typeof projectRunCreateResult>[0]
> = projectedResultWriter(projectRunCreateResult);

export const writeQuestionOpenResult: ProjectedWriter<
  Parameters<typeof projectQuestionOpenResult>[0]
> = projectedResultWriter(projectQuestionOpenResult);

export const writeQuestionReplyResult: ProjectedWriter<
  Parameters<typeof projectQuestionReplyResult>[0]
> = projectedResultWriter(projectQuestionReplyResult);

export const writeQuestionCancelResult: ProjectedWriter<
  Parameters<typeof projectQuestionCancelResult>[0]
> = projectedResultWriter(projectQuestionCancelResult);

export const writeDispatchSettleResult: ProjectedWriter<
  Parameters<typeof projectDispatchSettleResult>[0]
> = projectedResultWriter(projectDispatchSettleResult);
