import * as Effect from "effect/Effect";

import type { CliDependencies, CliIo } from "../../../index.js";
import { unexpected } from "../../../testing/cli.js";

const unexpectedDependencies: CliDependencies = {
  acknowledgeRunDelivery: unexpected,
  acquireTerminalController: unexpected,
  attachWorkspaceRepository: unexpected,
  cancelRunQuestion: unexpected,
  checkRunInbox: unexpected,
  closeTerminal: unexpected,
  createRun: unexpected,
  createSession: unexpected,
  createTerminal: unexpected,
  getReceipt: unexpected,
  interruptTurn: unexpected,
  listProjectContext: unexpected,
  listProjects: unexpected,
  listReceipts: unexpected,
  listRuns: unexpected,
  listSessionEvents: unexpected,
  listSessions: unexpected,
  listTasks: unexpected,
  listTerminalEvents: unexpected,
  listTerminals: unexpected,
  listWorkspaces: unexpected,
  openRunQuestion: unexpected,
  readStatus: unexpected,
  readTerminal: unexpected,
  recordProjectContext: unexpected,
  registerProject: unexpected,
  releaseTerminalController: unexpected,
  replyRunQuestion: unexpected,
  requestTerminalController: unexpected,
  resizeTerminal: unexpected,
  sendTurn: unexpected,
  settleRunDispatchTerminal: unexpected,
  showCurrentContext: unexpected,
  showDispatch: unexpected,
  showProject: unexpected,
  showProjectContext: unexpected,
  showRun: unexpected,
  showSession: unexpected,
  showTask: unexpected,
  showTerminal: unexpected,
  showTerminalControllerRequest: unexpected,
  showTurn: unexpected,
  showWorkspace: unexpected,
  signalTerminal: unexpected,
  startSession: unexpected,
  writeTerminalInput: unexpected,
};

export const makeDependencies = (
  overrides: Partial<CliDependencies> = {},
): CliDependencies => ({ ...unexpectedDependencies, ...overrides });

export const createIo = (prompt = "Inspect the repository.") => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdin: () => Effect.succeed(prompt),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};
