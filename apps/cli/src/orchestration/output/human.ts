import type {
  OrchestrationDispatchShowResult,
  OrchestrationInboxCheckResult,
  OrchestrationRunListResult,
  OrchestrationTaskListResult,
  OrchestrationTaskShowResult,
} from "@maiaos/sdk";

import {
  cell,
  type CliIo,
  formatRows,
  tab,
  withNextPage,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import type { CliNodeResult } from "../../local-node/index.js";

import {
  type CliCompactDelivery,
  type CliCompactQuestion,
  type CliDispatchSettleResult,
  type CliDispatchShowDispatch,
  type CliInboxAckResult,
  type CliQuestionCancelResult,
  type CliQuestionOpenResult,
  type CliQuestionReplyResult,
  type CliRunCreateResult,
  type CliRunShowResult,
  projectDispatchSettleResult,
  projectDispatchShowDispatch,
  projectInboxAckResult,
  projectQuestionCancelResult,
  projectQuestionOpenResult,
  projectQuestionReplyResult,
  projectRunCreateResult,
  projectRunShowResult,
} from "./compact-aggregate.js";
import {
  type CliRunListResult,
  projectRunListResult,
} from "./compact-run-list.js";

type OutputContext = { readonly io: CliIo; readonly json: boolean };

type CliInboxCheckItem = {
  readonly body: OrchestrationInboxCheckResult["items"][number]["message"]["body"];
  readonly deliveryId: OrchestrationInboxCheckResult["items"][number]["id"];
  readonly mailboxId: OrchestrationInboxCheckResult["items"][number]["mailboxId"];
  readonly sequence: OrchestrationInboxCheckResult["items"][number]["sequence"];
  readonly subject: OrchestrationInboxCheckResult["items"][number]["message"]["subject"];
  readonly type: OrchestrationInboxCheckResult["items"][number]["message"]["type"];
};

type CliInboxCheckResult = {
  readonly command: "run.inbox.check";
  readonly count: number;
  readonly items: readonly CliInboxCheckItem[];
  readonly mailboxId: OrchestrationInboxCheckResult["mailbox"]["id"];
  readonly mailboxRevision: OrchestrationInboxCheckResult["mailbox"]["revision"];
  readonly owner: OrchestrationInboxCheckResult["mailbox"]["owner"];
  readonly runId: OrchestrationInboxCheckResult["mailbox"]["runId"];
};

type CliTaskListItem = {
  readonly clientKey: OrchestrationTaskListResult["items"][number]["clientKey"];
  readonly dependencyTaskIds: OrchestrationTaskListResult["items"][number]["dependencyTaskIds"];
  readonly id: OrchestrationTaskListResult["items"][number]["id"];
  readonly revision: OrchestrationTaskListResult["items"][number]["revision"];
  readonly state: OrchestrationTaskListResult["items"][number]["state"];
};

type CliTaskListResult = {
  readonly command: "run.task.list";
  readonly count: number;
  readonly items: readonly CliTaskListItem[];
  readonly nextCursor?: OrchestrationTaskListResult["nextCursor"];
  readonly runId: OrchestrationTaskListResult["runId"];
};

type CliTaskShowTask = {
  readonly clientKey: OrchestrationTaskShowResult["task"]["clientKey"];
  readonly dependencyTaskIds: OrchestrationTaskShowResult["task"]["dependencyTaskIds"];
  readonly id: OrchestrationTaskShowResult["task"]["id"];
  readonly objective: OrchestrationTaskShowResult["task"]["objective"];
  readonly revision: OrchestrationTaskShowResult["task"]["revision"];
  readonly runId: OrchestrationTaskShowResult["task"]["runId"];
  readonly state: OrchestrationTaskShowResult["task"]["state"];
};

type CliTaskShowResult = {
  readonly command: "run.task.show";
  readonly task: CliTaskShowTask;
};

type CliDispatchShowResult = {
  readonly command: "run.dispatch.show";
  readonly dispatch: CliDispatchShowDispatch;
};

export type CliOrchestrationResult =
  | CliDispatchSettleResult
  | CliDispatchShowResult
  | CliInboxAckResult
  | CliInboxCheckResult
  | CliQuestionCancelResult
  | CliQuestionOpenResult
  | CliQuestionReplyResult
  | CliRunCreateResult
  | CliRunListResult
  | CliRunShowResult
  | CliTaskListResult
  | CliTaskShowResult;

export const formatInboxAck = (result: CliInboxAckResult): string =>
  `${tab([
    result.command,
    result.receipt.commandId,
    result.runId,
    result.owner.kind,
    result.owner.id,
    result.mailboxRevision,
    result.receipt.state,
  ])}\n${tab([
    result.delivery.deliveryId,
    result.delivery.sequence,
    result.delivery.type,
    cell(result.delivery.subject),
  ])}\n`;

const formatInboxCheck = (result: CliInboxCheckResult): string => {
  const header = tab([
    result.command,
    result.runId,
    result.owner.kind,
    result.owner.id,
    String(result.count),
    result.mailboxRevision,
  ]);
  if (result.items.length === 0) return `${header}\n`;
  return `${header}\n${result.items
    .map((item) =>
      tab([item.deliveryId, item.sequence, item.type, cell(item.subject)]),
    )
    .join("\n")}\n`;
};

export const formatRunList = (result: CliRunListResult): string =>
  withNextPage(
    formatRows(
      result.items,
      (item) =>
        tab([
          item.id,
          item.state,
          item.revision,
          item.terminalId,
          item.rootTaskId,
          item.dispatchTaskId,
        ]),
      {
        empty: "No runs.",
        headers: [
          "RUN",
          "STATE",
          "REVISION",
          "TERMINAL",
          "ROOT TASK",
          "DISPATCH TASK",
        ],
      },
    ),
    result.nextCursor,
  );

const formatTaskList = (result: CliTaskListResult): string =>
  withNextPage(
    formatRows(
      result.items,
      (item) => tab([item.id, item.clientKey, item.state, item.revision]),
      { empty: "No tasks.", headers: ["TASK", "KEY", "STATE", "REVISION"] },
    ),
    result.nextCursor,
  );

const formatTaskShow = (result: CliTaskShowResult): string =>
  [
    tab([
      result.command,
      result.task.runId,
      result.task.id,
      result.task.clientKey,
      result.task.state,
      result.task.revision,
    ]),
    cell(result.task.objective),
    "",
  ].join("\n");

const formatDispatchShow = (result: CliDispatchShowResult): string => {
  const header = tab([
    result.command,
    result.dispatch.runId,
    result.dispatch.id,
    result.dispatch.taskId,
    result.dispatch.state,
    result.dispatch.revision,
  ]);
  if (
    result.dispatch.state !== "failed" ||
    result.dispatch.failure === undefined
  ) {
    return `${header}\n`;
  }
  return `${header}\n${result.dispatch.failure.code}\t${result.dispatch.failure.platform}\n`;
};

const formatFailedDispatchLine = (dispatch: CliDispatchShowDispatch): string =>
  dispatch.state === "failed" && dispatch.failure !== undefined
    ? `${dispatch.failure.code}\t${dispatch.failure.platform}\n`
    : "";

const formatMailboxLines = (
  mailboxes: CliRunShowResult["aggregate"]["mailboxes"],
): string =>
  `${mailboxes.map((mailbox) => `${mailbox.owner.kind}\t${mailbox.id}\t${mailbox.revision}`).join("\n")}\n`;

const formatQuestionLines = (
  question: CliCompactQuestion | undefined,
): string => {
  if (question === undefined) return "";
  const lines = [
    `${question.id}\t${question.state}\t${question.revision}`,
    cell(question.subject),
    cell(question.body),
  ];
  if (question.state === "answered" && question.answer !== undefined) {
    lines.push(cell(question.answer));
  }
  return `${lines.join("\n")}\n`;
};

const formatDeliveryLine = (
  delivery: CliCompactDelivery | undefined,
): string =>
  delivery === undefined
    ? ""
    : `${delivery.deliveryId}\t${delivery.sequence}\t${delivery.type}\t${cell(delivery.subject)}\n`;

const formatCompactAggregateBody = (
  aggregate: CliRunShowResult["aggregate"],
  delivery?: CliCompactDelivery,
): string =>
  `${formatFailedDispatchLine(aggregate.dispatch)}${formatMailboxLines(aggregate.mailboxes)}${formatQuestionLines(aggregate.question)}${formatDeliveryLine(delivery)}`;

export const formatRunShow = (result: CliRunShowResult): string =>
  `${tab([
    result.command,
    result.aggregate.run.id,
    result.aggregate.run.state,
    result.aggregate.run.revision,
    result.aggregate.dispatch.id,
    result.aggregate.dispatch.state,
    result.aggregate.dispatch.revision,
  ])}\n${formatCompactAggregateBody(result.aggregate)}`;

export const formatRunCreate = (result: CliRunCreateResult): string =>
  `${tab([
    result.command,
    result.delivery,
    result.receipt.commandId,
    result.aggregate.run.id,
    result.aggregate.run.revision,
    result.aggregate.dispatch.id,
    result.aggregate.dispatch.revision,
  ])}\n${formatCompactAggregateBody(result.aggregate, result.initialDelivery)}`;

const formatQuestionMutation = (
  result: CliQuestionOpenResult | CliQuestionReplyResult,
): string =>
  `${tab([
    result.command,
    result.receipt.commandId,
    result.aggregate.run.id,
    result.aggregate.question?.id ?? "",
    result.aggregate.question?.revision ?? "",
    result.aggregate.run.revision,
    result.aggregate.dispatch.revision,
  ])}\n${formatCompactAggregateBody(result.aggregate, result.delivery)}`;

export const formatQuestionOpen = (result: CliQuestionOpenResult): string =>
  formatQuestionMutation(result);

const formatQuestionReply = (result: CliQuestionReplyResult): string =>
  formatQuestionMutation(result);

export const formatQuestionCancel = (result: CliQuestionCancelResult): string =>
  `${tab([
    result.command,
    result.receipt.commandId,
    result.aggregate.run.id,
    result.aggregate.run.revision,
    result.aggregate.dispatch.revision,
  ])}\n${formatCompactAggregateBody(result.aggregate)}`;

const formatDispatchSettle = (result: CliDispatchSettleResult): string =>
  `${tab([
    result.command,
    result.receipt.commandId,
    result.aggregate.run.id,
    result.aggregate.dispatch.state,
    result.aggregate.run.revision,
    result.aggregate.dispatch.revision,
  ])}\n${formatCompactAggregateBody(result.aggregate, result.delivery)}`;

/** Each orchestration result as a person reads it. */
export const formatCompactOrchestration = (
  result: CliOrchestrationResult,
): string => {
  if (result.command === "run.inbox.ack") return formatInboxAck(result);
  if (result.command === "run.inbox.check") return formatInboxCheck(result);
  if (result.command === "run.task.list") return formatTaskList(result);
  if (result.command === "run.task.show") return formatTaskShow(result);
  if (result.command === "run.dispatch.show") return formatDispatchShow(result);
  if (result.command === "run.show") return formatRunShow(result);
  if (result.command === "run.create") return formatRunCreate(result);
  if (result.command === "run.question.open") return formatQuestionOpen(result);
  if (result.command === "run.question.reply") {
    return formatQuestionReply(result);
  }
  if (result.command === "run.question.cancel") {
    return formatQuestionCancel(result);
  }
  if (result.command === "run.dispatch.settle-terminal") {
    return formatDispatchSettle(result);
  }
  return formatRunList(result);
};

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
