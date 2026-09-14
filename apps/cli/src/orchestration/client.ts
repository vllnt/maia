import type {
  OrchestrationDispatchSettleTerminalResult,
  OrchestrationDispatchShowResult,
  OrchestrationInboxAckResult,
  OrchestrationInboxCheckParameters,
  OrchestrationInboxCheckResult,
  OrchestrationQuestionCancelResult,
  OrchestrationQuestionOpenResult,
  OrchestrationQuestionReplyResult,
  OrchestrationRunCreateResult,
  OrchestrationRunListResult,
  OrchestrationRunShowResult,
  OrchestrationTaskGraph,
  OrchestrationTaskListResult,
  OrchestrationTaskShowResult,
} from "@maiaos/sdk";
import {
  inspectOrchestrationRunCreateAdmission,
  orchestrationDispatchSettleTerminalParametersSchema,
  orchestrationDispatchShowParametersSchema,
  orchestrationInboxAckParametersSchema,
  orchestrationInboxCheckParametersSchema,
  orchestrationQuestionCancelParametersSchema,
  orchestrationQuestionOpenParametersSchema,
  orchestrationQuestionReplyParametersSchema,
  orchestrationRunCreateParametersSchema,
  orchestrationRunListParametersSchema,
  orchestrationRunShowParametersSchema,
  orchestrationTaskListParametersSchema,
  orchestrationTaskShowParametersSchema,
} from "@maiaos/sdk";

import {
  type CliNodeOperations,
  type CliNodeResult,
  invalidNodeInput,
  makeCliNodeOperations,
  newCliIdentifier,
} from "../local-node/client.js";

type MutationInput = { readonly commandId?: string };
type CreateRunInput = {
  readonly commandId?: string;
  readonly graph: OrchestrationTaskGraph;
  readonly terminalId: string;
  readonly workspaceId: string;
};
const admittedRunCreateParameters = (
  input: CreateRunInput,
  commandId: string,
) => {
  const parameters = orchestrationRunCreateParametersSchema.safeParse({
    commandId,
    expectedRevision: "0",
    graph: input.graph,
    terminalId: input.terminalId,
    workspaceId: input.workspaceId,
  });
  if (!parameters.success) return;
  try {
    inspectOrchestrationRunCreateAdmission(parameters.data);
  } catch {
    return;
  }
  return parameters.data;
};

// eslint-disable-next-line max-lines-per-function -- Mechanical binding keeps every Node operation on one explicit invocation connector.
export const makeOrchestrationClient = (node: CliNodeOperations) => {
  const createRun = (
    input: CreateRunInput,
  ): Promise<CliNodeResult<OrchestrationRunCreateResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    const parameters = admittedRunCreateParameters(input, commandId);
    if (parameters === undefined) return invalidNodeInput();
    return node.runNodeClientOperation(
      (client, options) => client.createOrchestrationRun(parameters, options),
      { commandId },
    );
  };

  const listRuns = (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly workspaceId: string;
  }): Promise<CliNodeResult<OrchestrationRunListResult>> => {
    return node.runValidatedNodeOperation(
      input,
      orchestrationRunListParametersSchema,
      (client, parameters, options) =>
        client.listOrchestrationRuns(parameters, options),
    );
  };

  const showRun = (
    runId: string,
  ): Promise<CliNodeResult<OrchestrationRunShowResult>> => {
    return node.runValidatedNodeOperation(
      { runId },
      orchestrationRunShowParametersSchema,
      (client, parameters, options) =>
        client.showOrchestrationRun(parameters, options),
    );
  };

  const listTasks = (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly runId: string;
  }): Promise<CliNodeResult<OrchestrationTaskListResult>> => {
    return node.runValidatedNodeOperation(
      input,
      orchestrationTaskListParametersSchema,
      (client, parameters, options) =>
        client.listOrchestrationTasks(parameters, options),
    );
  };

  const showDispatch = (
    runId: string,
  ): Promise<CliNodeResult<OrchestrationDispatchShowResult>> => {
    return node.runValidatedNodeOperation(
      { runId },
      orchestrationDispatchShowParametersSchema,
      (client, parameters, options) =>
        client.showOrchestrationDispatch(parameters, options),
    );
  };

  const showTask = (input: {
    readonly runId: string;
    readonly taskId: string;
  }): Promise<CliNodeResult<OrchestrationTaskShowResult>> => {
    return node.runValidatedNodeOperation(
      input,
      orchestrationTaskShowParametersSchema,
      (client, parameters, options) =>
        client.showOrchestrationTask(parameters, options),
    );
  };

  const checkRunInbox = (
    input: OrchestrationInboxCheckParameters,
  ): Promise<CliNodeResult<OrchestrationInboxCheckResult>> => {
    return node.runValidatedNodeOperation(
      input,
      orchestrationInboxCheckParametersSchema,
      (client, parameters, options) =>
        client.checkOrchestrationInbox(parameters, options),
    );
  };

  const acknowledgeRunDelivery = (
    input: MutationInput & {
      readonly coordinatorEpoch: 1;
      readonly deliveryId: string;
      readonly expectedMailboxRevision: string;
      readonly owner: OrchestrationInboxCheckParameters["owner"];
      readonly runId: string;
    },
  ): Promise<CliNodeResult<OrchestrationInboxAckResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      orchestrationInboxAckParametersSchema,
      (client, parameters, options) =>
        client.acknowledgeOrchestrationDelivery(parameters, options),
      { commandId },
    );
  };

  type QuestionScopeInput = MutationInput & {
    readonly coordinatorEpoch: 1;
    readonly dispatchId: string;
    readonly expectedDispatchRevision: string;
    readonly expectedRunRevision: string;
    readonly runId: string;
  };

  const openRunQuestion = (
    input: QuestionScopeInput & {
      readonly body: string;
      readonly subject: string;
    },
  ): Promise<CliNodeResult<OrchestrationQuestionOpenResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      orchestrationQuestionOpenParametersSchema,
      (client, parameters, options) =>
        client.openOrchestrationQuestion(parameters, options),
      { commandId },
    );
  };

  const replyRunQuestion = (
    input: QuestionScopeInput & {
      readonly answer: string;
      readonly expectedQuestionRevision: string;
      readonly questionId: string;
    },
  ): Promise<CliNodeResult<OrchestrationQuestionReplyResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      orchestrationQuestionReplyParametersSchema,
      (client, parameters, options) =>
        client.replyOrchestrationQuestion(parameters, options),
      { commandId },
    );
  };

  const cancelRunQuestion = (
    input: QuestionScopeInput & {
      readonly expectedQuestionRevision: string;
      readonly questionId: string;
    },
  ): Promise<CliNodeResult<OrchestrationQuestionCancelResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      orchestrationQuestionCancelParametersSchema,
      (client, parameters, options) =>
        client.cancelOrchestrationQuestion(parameters, options),
      { commandId },
    );
  };

  const settleRunDispatchTerminal = (
    input: QuestionScopeInput,
  ): Promise<CliNodeResult<OrchestrationDispatchSettleTerminalResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      orchestrationDispatchSettleTerminalParametersSchema,
      (client, parameters, options) =>
        client.settleOrchestrationDispatchTerminal(parameters, options),
      { commandId },
    );
  };

  return {
    acknowledgeRunDelivery,
    cancelRunQuestion,
    checkRunInbox,
    createRun,
    listRuns,
    listTasks,
    openRunQuestion,
    replyRunQuestion,
    settleRunDispatchTerminal,
    showDispatch,
    showRun,
    showTask,
  };
};

export const {
  acknowledgeRunDelivery,
  cancelRunQuestion,
  checkRunInbox,
  createRun,
  listRuns,
  listTasks,
  openRunQuestion,
  replyRunQuestion,
  settleRunDispatchTerminal,
  showDispatch,
  showRun,
  showTask,
} = makeOrchestrationClient(makeCliNodeOperations());
