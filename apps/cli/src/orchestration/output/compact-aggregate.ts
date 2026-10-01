import type {
  OrchestrationAggregate,
  OrchestrationDelivery,
  OrchestrationDispatchSettleTerminalResult,
  OrchestrationDispatchShowResult,
  OrchestrationInboxAckResult,
  OrchestrationQuestion,
  OrchestrationQuestionCancelResult,
  OrchestrationQuestionOpenResult,
  OrchestrationQuestionReplyResult,
  OrchestrationRunCreateResult,
  OrchestrationRunShowResult,
} from "@maiaos/sdk";

type ProtocolDispatch = OrchestrationDispatchShowResult["dispatch"];
type ProtocolReceipt = OrchestrationRunCreateResult["receipt"];

export type CliDispatchShowDispatch = {
  readonly attemptId: ProtocolDispatch["attemptId"];
  readonly failure?: Extract<
    ProtocolDispatch,
    { readonly state: "failed" }
  >["failure"];
  readonly id: ProtocolDispatch["id"];
  readonly revision: ProtocolDispatch["revision"];
  readonly runId: ProtocolDispatch["runId"];
  readonly state: ProtocolDispatch["state"];
  readonly taskId: ProtocolDispatch["taskId"];
  readonly terminalId: ProtocolDispatch["terminalId"];
};

export type CliCompactMailbox = {
  readonly id: OrchestrationAggregate["mailboxes"][number]["id"];
  readonly owner: OrchestrationAggregate["mailboxes"][number]["owner"];
  readonly revision: OrchestrationAggregate["mailboxes"][number]["revision"];
};

export type CliCompactQuestion = {
  readonly answer?: Extract<
    OrchestrationQuestion,
    { readonly state: "answered" }
  >["answer"];
  readonly body: OrchestrationQuestion["body"];
  readonly id: OrchestrationQuestion["id"];
  readonly revision: OrchestrationQuestion["revision"];
  readonly state: OrchestrationQuestion["state"];
  readonly subject: OrchestrationQuestion["subject"];
  readonly taskId: OrchestrationQuestion["taskId"];
};

export type CliCompactAggregate = {
  readonly attempt: {
    readonly id: OrchestrationAggregate["attempt"]["id"];
    readonly revision: OrchestrationAggregate["attempt"]["revision"];
    readonly state: OrchestrationAggregate["attempt"]["state"];
    readonly taskId: OrchestrationAggregate["attempt"]["taskId"];
  };
  readonly dispatch: CliDispatchShowDispatch;
  readonly mailboxes: readonly CliCompactMailbox[];
  readonly question?: CliCompactQuestion;
  readonly run: {
    readonly dispatchTaskId: OrchestrationAggregate["run"]["dispatchTaskId"];
    readonly id: OrchestrationAggregate["run"]["id"];
    readonly revision: OrchestrationAggregate["run"]["revision"];
    readonly rootTaskId: OrchestrationAggregate["run"]["rootTaskId"];
    readonly state: OrchestrationAggregate["run"]["state"];
    readonly terminalId: OrchestrationAggregate["run"]["terminalId"];
    readonly workspaceId: OrchestrationAggregate["run"]["workspaceId"];
  };
  readonly taskCount: number;
};

export type CliCompactDelivery = {
  readonly deliveryId: OrchestrationDelivery["id"];
  readonly mailboxId: OrchestrationDelivery["mailboxId"];
  readonly questionId?: string;
  readonly sequence: OrchestrationDelivery["sequence"];
  readonly subject: OrchestrationDelivery["message"]["subject"];
  readonly type: OrchestrationDelivery["message"]["type"];
};

export type CliCompactReceipt = {
  readonly aggregateRevision: ProtocolReceipt["aggregateRevision"];
  readonly commandId: ProtocolReceipt["commandId"];
  readonly receiptId: ProtocolReceipt["receiptId"];
  readonly state: ProtocolReceipt["state"];
  readonly target: ProtocolReceipt["target"];
};

export type CliRunShowResult = {
  readonly aggregate: CliCompactAggregate;
  readonly command: "run.show";
};

export type CliRunCreateResult = {
  readonly aggregate: CliCompactAggregate;
  readonly command: "run.create";
  readonly delivery: OrchestrationRunCreateResult["delivery"];
  readonly initialDelivery: CliCompactDelivery;
  readonly receipt: CliCompactReceipt;
};

export type CliQuestionOpenResult = {
  readonly aggregate: CliCompactAggregate;
  readonly command: "run.question.open";
  readonly delivery: CliCompactDelivery;
  readonly receipt: CliCompactReceipt;
};

export type CliQuestionReplyResult = {
  readonly aggregate: CliCompactAggregate;
  readonly command: "run.question.reply";
  readonly delivery: CliCompactDelivery;
  readonly receipt: CliCompactReceipt;
};

export type CliQuestionCancelResult = {
  readonly aggregate: CliCompactAggregate;
  readonly command: "run.question.cancel";
  readonly receipt: CliCompactReceipt;
};

export type CliDispatchSettleResult = {
  readonly aggregate: CliCompactAggregate;
  readonly command: "run.dispatch.settle-terminal";
  readonly delivery: CliCompactDelivery;
  readonly receipt: CliCompactReceipt;
};

export type CliInboxAckResult = {
  readonly command: "run.inbox.ack";
  readonly delivery: CliCompactDelivery;
  readonly mailboxId: OrchestrationInboxAckResult["mailbox"]["id"];
  readonly mailboxRevision: OrchestrationInboxAckResult["mailbox"]["revision"];
  readonly owner: OrchestrationInboxAckResult["mailbox"]["owner"];
  readonly receipt: CliCompactReceipt;
  readonly runId: OrchestrationInboxAckResult["mailbox"]["runId"];
};

export const projectDispatchShowDispatch = (
  dispatch: ProtocolDispatch,
): CliDispatchShowDispatch => ({
  attemptId: dispatch.attemptId,
  ...(dispatch.state === "failed" ? { failure: dispatch.failure } : {}),
  id: dispatch.id,
  revision: dispatch.revision,
  runId: dispatch.runId,
  state: dispatch.state,
  taskId: dispatch.taskId,
  terminalId: dispatch.terminalId,
});

const projectMailbox = (
  mailbox: OrchestrationAggregate["mailboxes"][number],
): CliCompactMailbox => ({
  id: mailbox.id,
  owner: { id: mailbox.owner.id, kind: mailbox.owner.kind },
  revision: mailbox.revision,
});

const projectQuestion = (
  question: OrchestrationQuestion,
): CliCompactQuestion => ({
  ...(question.state === "answered" ? { answer: question.answer } : {}),
  body: question.body,
  id: question.id,
  revision: question.revision,
  state: question.state,
  subject: question.subject,
  taskId: question.taskId,
});

export const projectOrchestrationAggregate = (
  aggregate: OrchestrationAggregate,
): CliCompactAggregate => ({
  attempt: {
    id: aggregate.attempt.id,
    revision: aggregate.attempt.revision,
    state: aggregate.attempt.state,
    taskId: aggregate.attempt.taskId,
  },
  dispatch: projectDispatchShowDispatch(aggregate.dispatch),
  mailboxes: [...aggregate.mailboxes]
    .map(projectMailbox)
    .sort((left, right) => left.owner.kind.localeCompare(right.owner.kind)),
  ...(aggregate.question === undefined
    ? {}
    : { question: projectQuestion(aggregate.question) }),
  run: {
    dispatchTaskId: aggregate.run.dispatchTaskId,
    id: aggregate.run.id,
    revision: aggregate.run.revision,
    rootTaskId: aggregate.run.rootTaskId,
    state: aggregate.run.state,
    terminalId: aggregate.run.terminalId,
    workspaceId: aggregate.run.workspaceId,
  },
  taskCount: aggregate.tasks.length,
});

export const projectOrchestrationDelivery = (
  delivery: OrchestrationDelivery,
): CliCompactDelivery => ({
  deliveryId: delivery.id,
  mailboxId: delivery.mailboxId,
  ...("questionId" in delivery.message
    ? { questionId: delivery.message.questionId }
    : {}),
  sequence: delivery.sequence,
  subject: delivery.message.subject,
  type: delivery.message.type,
});

export const projectOrchestrationReceipt = (
  receipt: ProtocolReceipt,
): CliCompactReceipt => ({
  aggregateRevision: receipt.aggregateRevision,
  commandId: receipt.commandId,
  receiptId: receipt.receiptId,
  state: receipt.state,
  target: receipt.target,
});

export const projectRunShowResult = (
  value: OrchestrationRunShowResult,
): CliRunShowResult => ({
  aggregate: projectOrchestrationAggregate(value.aggregate),
  command: "run.show",
});

export const projectRunCreateResult = (
  value: OrchestrationRunCreateResult,
): CliRunCreateResult => ({
  aggregate: projectOrchestrationAggregate(value.aggregate),
  command: "run.create",
  delivery: value.delivery,
  initialDelivery: projectOrchestrationDelivery(value.initialDelivery),
  receipt: projectOrchestrationReceipt(value.receipt),
});

export const projectQuestionOpenResult = (
  value: OrchestrationQuestionOpenResult,
): CliQuestionOpenResult => ({
  aggregate: projectOrchestrationAggregate(value.aggregate),
  command: "run.question.open",
  delivery: projectOrchestrationDelivery(value.delivery),
  receipt: projectOrchestrationReceipt(value.receipt),
});

export const projectQuestionReplyResult = (
  value: OrchestrationQuestionReplyResult,
): CliQuestionReplyResult => ({
  aggregate: projectOrchestrationAggregate(value.aggregate),
  command: "run.question.reply",
  delivery: projectOrchestrationDelivery(value.delivery),
  receipt: projectOrchestrationReceipt(value.receipt),
});

export const projectQuestionCancelResult = (
  value: OrchestrationQuestionCancelResult,
): CliQuestionCancelResult => ({
  aggregate: projectOrchestrationAggregate(value.aggregate),
  command: "run.question.cancel",
  receipt: projectOrchestrationReceipt(value.receipt),
});

export const projectDispatchSettleResult = (
  value: OrchestrationDispatchSettleTerminalResult,
): CliDispatchSettleResult => ({
  aggregate: projectOrchestrationAggregate(value.aggregate),
  command: "run.dispatch.settle-terminal",
  delivery: projectOrchestrationDelivery(value.delivery),
  receipt: projectOrchestrationReceipt(value.receipt),
});

export const projectInboxAckResult = (
  value: OrchestrationInboxAckResult,
): CliInboxAckResult => ({
  command: "run.inbox.ack",
  delivery: projectOrchestrationDelivery(value.delivery),
  mailboxId: value.mailbox.id,
  mailboxRevision: value.mailbox.revision,
  owner: { id: value.mailbox.owner.id, kind: value.mailbox.owner.kind },
  receipt: projectOrchestrationReceipt(value.receipt),
  runId: value.mailbox.runId,
});
