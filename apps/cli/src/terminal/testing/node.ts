import * as Effect from "effect/Effect";

import type { CliDependencies, CliIo } from "../../index.js";
import { unexpected } from "../../testing/cli.js";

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

export const createIo = (stdin?: CliIo["stdin"]) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    ...(stdin === undefined ? {} : { stdin }),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

export const recordedAt = "2026-08-11T18:00:00.000Z";
export const terminal = {
  chunkHead: "0",
  createdAt: recordedAt,
  id: "terminal_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 1,
  state: "unavailable",
  unavailability: {
    code: "terminal_containment_unsupported",
    platform: "darwin",
  },
  updatedAt: recordedAt,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;

export const liveCapability = {
  assumption: "cooperative_unsandboxed_local_user_code_may_include_automation",
  hardContainment: false,
  limits: {
    cpuTime: "unavailable",
    memory: "unavailable",
    processCount: "unavailable",
    survivorCleanup: "unavailable",
    wallTime: "cooperative",
  },
  measurementSources: {
    host: "process_host",
    knownMembers: "darwin_descendant_snapshot",
  },
  releaseQualified: false,
  revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1",
  sourceCandidate: true,
  tier: "local_user_interactive_terminal",
} as const;

export const controllerFenceArguments = [
  "--controller-epoch",
  "2",
  "--controller-expires-at",
  "2026-08-12T09:00:00.000Z",
  "--controller-id",
  "controller_01",
  "--controller-revision",
  "3",
  "--expected-revision",
  "9",
  "--terminal-generation",
  "1",
] as const;

export const nodeUnavailable = () =>
  Effect.succeed({
    error: {
      code: "node_unavailable" as const,
      message: "The node is unavailable.",
      retryable: true,
    },
    ok: false as const,
  });
