import assert from "node:assert/strict";
import test from "node:test";

import type {
  LocalNodeClient,
  localNodeRequestPayloadSchema,
} from "@maiaos/sdk";

import {
  AGENT_HELP_USAGE,
  HELP_USAGE,
  helpUsageAvailability,
  RECOVERY_HELP_USAGE,
} from "./help.js";

type LocalNodeProtocolMethod = ReturnType<
  typeof localNodeRequestPayloadSchema.parse
>["method"];
type LocalNodeSdkOperation = keyof LocalNodeClient;

const classifications = [
  "callable_foundation",
  "callable_source_candidate_release_disabled",
  "desktop_lifecycle_owner_only",
  "internal_test_only_source_candidate_release_disabled",
  "unavailable_protocol_only",
] as const;

export type CliNodeOperationClassification = (typeof classifications)[number];

type CallableNodeOperation = {
  readonly additionalUsageClassifications: readonly (
    "callable_foundation" | "callable_source_candidate_release_disabled"
  )[];
  readonly additionalUsages: readonly string[];
  readonly classification:
    "callable_foundation" | "callable_source_candidate_release_disabled";
  readonly method: LocalNodeProtocolMethod;
  readonly route: string;
  readonly sdkOperation: LocalNodeSdkOperation;
  readonly usage: string;
};

type NonCallableSdkOperation = {
  readonly classification:
    | "desktop_lifecycle_owner_only"
    | "internal_test_only_source_candidate_release_disabled";
  readonly method: LocalNodeProtocolMethod;
  readonly sdkOperation: LocalNodeSdkOperation;
};

type ProtocolOnlyOperation = {
  readonly classification: "unavailable_protocol_only";
  readonly method: LocalNodeProtocolMethod;
};

export type CliNodeOperationInventoryEntry =
  CallableNodeOperation | NonCallableSdkOperation | ProtocolOnlyOperation;

type CallableInventoryRow = readonly [
  classification: 0 | 1,
  method: LocalNodeProtocolMethod,
  sdkOperation: LocalNodeSdkOperation,
  usage: string,
  additionalUsage?: string,
];
type NonCallableSdkInventoryRow = readonly [
  classification: 2 | 3,
  method: LocalNodeProtocolMethod,
  sdkOperation: LocalNodeSdkOperation,
];
type ProtocolOnlyInventoryRow = readonly [
  classification: 4,
  method: LocalNodeProtocolMethod,
];
type InventoryRow =
  CallableInventoryRow | NonCallableSdkInventoryRow | ProtocolOnlyInventoryRow;

const terminalFencedUsage = (prefix: string): string =>
  `${prefix} --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]`;

const inventoryRows = [
  [0, "node.status", "status", "maia [--json] status"],
  [
    0,
    "monitor.bootstrap.create",
    "createMonitorBootstrap",
    "maia [--json] monitor",
  ],
  [
    1,
    "context.show",
    "showCurrentContext",
    "maia [--json] context show [--attached]",
  ],
  [
    1,
    "execution.catalog.get",
    "readExecutionCatalog",
    "maia [--json] execution catalog",
  ],
  [
    1,
    "execution.command.run",
    "runExecutionCommand",
    "maia [--json] execution command run <instance-id> --expected-revision <revision> [--command-id <id>] -- <absolute-executable> [arguments...]",
  ],
  [
    1,
    "execution.file.read",
    "readExecutionFile",
    "maia [--json] execution file read <instance-id> <relative-path> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.checkpoint.create",
    "createExecutionCheckpoint",
    "maia [--json] execution checkpoint create <instance-id> --expected-instance-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.checkpoint.show",
    "showExecutionCheckpoint",
    "maia [--json] execution checkpoint show <checkpoint-id>",
  ],
  [
    1,
    "execution.worktree.create",
    "createExecutionWorktree",
    "maia [--json] execution worktree create <project-id> <repository-id> <base-revision> --expected-project-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.worktree.import",
    "importExecutionWorktree",
    "maia [--json] execution worktree import <project-id> <repository-id> <root-path> --expected-project-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.worktree.status",
    "showExecutionWorktreeStatus",
    "maia [--json] execution worktree status <workspace-id>",
  ],
  [
    1,
    "execution.worktree.reconcile",
    "reconcileExecutionWorktree",
    "maia [--json] execution worktree reconcile <operation-id> --expected-operation-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.worktree.remove.plan",
    "planExecutionWorktreeRemove",
    "maia [--json] execution worktree remove plan <workspace-id>",
  ],
  [
    1,
    "execution.worktree.remove.apply",
    "removeExecutionWorktree",
    "maia [--json] execution worktree remove apply <workspace-id> <plan-id> --plan-digest <digest> --expected-workspace-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.placement.create",
    "createExecutionPlacement",
    "maia [--json] execution placement create session <session-id> <instance-id> --expected-session-revision <revision> --expected-workspace-revision <revision> --expected-instance-revision <revision> [--command-id <id>]",
    "maia [--json] execution placement create attempt <run-id> <task-id> <attempt-id> <instance-id> --expected-attempt-revision <revision> --expected-workspace-revision <revision> --expected-instance-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.placement.show",
    "showExecutionPlacement",
    "maia [--json] execution placement show session <session-id>",
    "maia [--json] execution placement show attempt <attempt-id>",
  ],
  [2, "node.shutdown", "shutdown"],
  [
    0,
    "project.register",
    "registerProject",
    "maia [--json] project add <repository> [--name <name>] [--command-id <id>]",
  ],
  [
    0,
    "project.list",
    "listProjects",
    "maia [--json] project list [--limit <1..100>] [--after <cursor>]",
  ],
  [0, "project.show", "showProject", "maia [--json] project show <project-id>"],
  [1, "provider.pool.list", "listProviderPools", "maia [--json] provider list"],
  [
    0,
    "receipt.list",
    "listReceipts",
    "maia [--json] receipt list [--limit <1..32>] [--after <cursor>] [--actor <actor-id>] [--method <method>] [--since <recorded-at>] [--until <recorded-at>]",
  ],
  [0, "receipt.get", "getReceipt", "maia [--json] receipt show <command-id>"],
  [
    1,
    "run.create",
    "createOrchestrationRun",
    "maia [--json] run create <workspace-id> <terminal-id> --graph-stdin [--command-id <id>]",
  ],
  [
    1,
    "run.list",
    "listOrchestrationRuns",
    "maia [--json] run list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [1, "run.show", "showOrchestrationRun", "maia [--json] run show <run-id>"],
  [
    1,
    "run.task.list",
    "listOrchestrationTasks",
    "maia [--json] run task list <run-id> [--limit <1..32>] [--after <cursor>]",
  ],
  [
    1,
    "run.task.show",
    "showOrchestrationTask",
    "maia [--json] run task show <run-id> <task-id>",
  ],
  [
    1,
    "run.inbox.check",
    "checkOrchestrationInbox",
    "maia [--json] run inbox check <run-id> --owner <run|dispatch> --owner-id <id> --coordinator-epoch 1 [--limit <1..16>]",
  ],
  [
    1,
    "run.inbox.ack",
    "acknowledgeOrchestrationDelivery",
    "maia [--json] run inbox ack <run-id> --owner <run|dispatch> --owner-id <id> --delivery-id <id> --expected-mailbox-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
  ],
  [
    1,
    "run.question.open",
    "openOrchestrationQuestion",
    "maia [--json] run question open <run-id> <dispatch-id> --subject <text> --body-stdin --expected-run-revision <revision> --expected-dispatch-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
  ],
  [
    1,
    "run.question.reply",
    "replyOrchestrationQuestion",
    "maia [--json] run question reply <run-id> <dispatch-id> <question-id> --answer-stdin --expected-run-revision <revision> --expected-dispatch-revision <revision> --expected-question-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
  ],
  [
    1,
    "run.question.cancel",
    "cancelOrchestrationQuestion",
    "maia [--json] run question cancel <run-id> <dispatch-id> <question-id> --expected-run-revision <revision> --expected-dispatch-revision <revision> --expected-question-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
  ],
  [
    1,
    "run.dispatch.show",
    "showOrchestrationDispatch",
    "maia [--json] run dispatch show <run-id>",
  ],
  [
    1,
    "run.dispatch.settle-terminal",
    "settleOrchestrationDispatchTerminal",
    "maia [--json] run dispatch settle-terminal <run-id> <dispatch-id> --expected-run-revision <revision> --expected-dispatch-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
  ],
  [3, "integration.plan.codex", "planCodexIntegration"],
  [3, "integration.apply.codex", "applyCodexIntegration"],
  [3, "integration.status.codex", "statusCodexIntegration"],
  [3, "integration.remove.codex", "removeCodexIntegration"],
  [3, "integration.plan.pi-rpc", "planPiRpcIntegration"],
  [3, "integration.apply.pi-rpc", "applyPiRpcIntegration"],
  [3, "integration.status.pi-rpc", "statusPiRpcIntegration"],
  [3, "integration.remove.pi-rpc", "removePiRpcIntegration"],
  [3, "harness.installed.list", "listInstalledHarnesses"],
  [3, "runtime.probe", "probeRuntime"],
  [
    0,
    "session.create",
    "createSession",
    "maia [--json] session create <workspace-id> [--command-id <id>]",
  ],
  [
    0,
    "session.events.list",
    "listSessionEvents",
    "maia [--json] session events <session-id> [--limit <1..32>] [--after <session-cursor>]",
  ],
  [
    1,
    "session.inbox.ack",
    "acknowledgeSessionDelivery",
    "maia [--json] session inbox ack <delivery-id> --attached --expected-mailbox-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "session.inbox.check",
    "checkSessionInbox",
    "maia [--json] session inbox check --attached [--limit <1..16>]",
  ],
  [
    0,
    "session.list",
    "listSessions",
    "maia [--json] session list --project <project-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "session.message.send",
    "sendSessionMessage",
    "maia [--json] session message send <recipient-session-id> --attached --subject <text> --body-stdin [--command-id <id>]",
  ],
  [0, "session.show", "showSession", "maia [--json] session show <session-id>"],
  [
    1,
    "session.start",
    "startSession",
    "maia [--json] session start <session-id> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.relocation.plan",
    "planExecutionRelocation",
    "maia [--json] session relocate plan <session-id> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch>",
  ],
  [
    1,
    "execution.relocation.apply",
    "applyExecutionRelocation",
    "maia [--json] session relocate apply <session-id> <plan-id> --plan-digest <digest> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch> [--command-id <id>]",
  ],
  [
    1,
    "execution.relocation.show",
    "showExecutionRelocation",
    "maia [--json] session relocate show <relocation-id>",
  ],
  [
    1,
    "execution.relocation.reconcile",
    "reconcileExecutionRelocation",
    "maia [--json] session relocate reconcile <relocation-id> --expected-operation-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "terminal.create",
    "createTerminal",
    "maia [--json] terminal create <workspace-id> [--interactive --columns <2..500> --rows <2..300>] [--command-id <id>]",
  ],
  [
    1,
    "terminal.controller.request",
    "requestTerminalController",
    "maia [--json] terminal controller request <terminal-id> --terminal-generation <1..65535> --lease-ms <1000..30000> [--command-id <id>]",
  ],
  [
    1,
    "terminal.controller.request.show",
    "showTerminalControllerRequest",
    "maia [--json] terminal controller request show <terminal-id> <controller-request-id> --terminal-generation <1..65535>",
  ],
  [
    1,
    "terminal.controller.acquire",
    "acquireTerminalController",
    "maia [--json] terminal controller acquire <terminal-id> <controller-request-id> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "terminal.controller.release",
    "releaseTerminalController",
    terminalFencedUsage(
      "maia [--json] terminal controller release <terminal-id>",
    ),
  ],
  [4, "terminal.controller.renew"],
  [
    1,
    "terminal.events.list",
    "listTerminalEvents",
    "maia [--json] terminal events <terminal-id> [--limit <1..32>] [--after <terminal-cursor>]",
  ],
  [
    1,
    "terminal.input.write",
    "writeTerminalInput",
    terminalFencedUsage(
      "maia [--json] terminal input write <terminal-id> --input-stdin --input-id <id> --input-sequence <1..2147483647>",
    ),
  ],
  [
    1,
    "terminal.list",
    "listTerminals",
    "maia [--json] terminal list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [4, "terminal.mutation.reconcile"],
  [4, "terminal.observer.attach"],
  [4, "terminal.observer.check"],
  [4, "terminal.observer.detach"],
  [4, "terminal.observer.resync"],
  [
    1,
    "terminal.read",
    "readTerminal",
    "maia [--json] terminal read <terminal-id> [--limit <1..8>] [--after <chunk-cursor>]",
  ],
  [
    1,
    "terminal.session.resize",
    "resizeTerminal",
    terminalFencedUsage(
      "maia [--json] terminal resize <terminal-id> --columns <2..500> --rows <2..300>",
    ),
  ],
  [
    1,
    "terminal.show",
    "showTerminal",
    "maia [--json] terminal show <terminal-id>",
  ],
  [
    1,
    "terminal.session.signal",
    "signalTerminal",
    terminalFencedUsage(
      "maia [--json] terminal signal <terminal-id> --signal <hangup|interrupt|terminate>",
    ),
  ],
  [
    1,
    "terminal.session.close",
    "closeTerminal",
    terminalFencedUsage("maia [--json] terminal close <terminal-id>"),
  ],
  [4, "terminal.session.delete"],
  [4, "terminal.session.restart"],
  [
    1,
    "turn.interrupt",
    "interruptTurn",
    "maia [--json] turn interrupt <turn-id> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "turn.send",
    "sendTurn",
    "maia [--json] turn send <session-id> --prompt-stdin --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "turn.show",
    "showTurn",
    "maia [--json] turn show <turn-id> [--include-content]",
  ],
  [3, "voice.pi.relay", "relayVoiceToPi"],
  [3, "voice.pi.relay.preview", "previewVoiceToPi"],
  [3, "voice.pi.relay.reconcile", "reconcileVoiceToPi"],
  [
    1,
    "workspace.context.show",
    "showWorkspaceContext",
    "maia [--json] workspace context show",
  ],
  [
    0,
    "workspace.list",
    "listWorkspaces",
    "maia [--json] workspace list --project <project-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "workspace.membership.attach",
    "attachWorkspaceMembership",
    "maia [--json] workspace membership attach <workspace-id> <project-id> <repository-id> --expected-workspace-revision <revision> --expected-context-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "workspace.select",
    "selectWorkspace",
    "maia [--json] workspace select <workspace-id> <project-id> <repository-id> --expected-active-workspace-id <workspace-id> --expected-active-context-revision <revision> --expected-workspace-revision <revision> --expected-context-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "workspace.execution.show",
    "showWorkspaceExecution",
    "maia [--json] workspace execution show <workspace-id>",
  ],
  [
    1,
    "workspace.execution.configure",
    "configureWorkspaceExecution",
    "maia [--json] workspace execution set <workspace-id> (--profile <profile-id> | --policy <policy-id>) --expected-revision <revision> [--command-id <id>]",
    "maia [--json] workspace execution clear <workspace-id> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    0,
    "workspace.show",
    "showWorkspace",
    "maia [--json] workspace show <workspace-id>",
  ],
  [
    0,
    "workspace.repository.attach",
    "attachWorkspaceRepository",
    "maia [--json] workspace repo add <workspace-id> <repository> --expected-revision <revision> [--name <name>] [--command-id <id>]",
  ],
] as const satisfies readonly InventoryRow[];

type RegisteredProtocolMethod = (typeof inventoryRows)[number][1];
type RegisteredSdkOperation<TEntry> = TEntry extends readonly [
  0 | 1 | 2 | 3,
  LocalNodeProtocolMethod,
  infer TOperation,
  ...(readonly unknown[]),
]
  ? TOperation
  : never;

const protocolInventoryIsExhaustive: Exclude<
  LocalNodeProtocolMethod,
  RegisteredProtocolMethod
> extends never
  ? true
  : false = true;

const sdkInventoryIsExhaustive: Exclude<
  LocalNodeSdkOperation,
  RegisteredSdkOperation<(typeof inventoryRows)[number]>
> extends never
  ? true
  : false = true;

const routeFromUsage = (usage: string): string => {
  const tokens = usage.slice("maia [--json] ".length).split(" ");
  const boundary = tokens.findIndex(
    (token) =>
      token.startsWith("<") || token.startsWith("[") || token.startsWith("--"),
  );
  return tokens.slice(0, boundary === -1 ? tokens.length : boundary).join(" ");
};

export const CLI_NODE_OPERATION_INVENTORY: readonly CliNodeOperationInventoryEntry[] =
  protocolInventoryIsExhaustive && sdkInventoryIsExhaustive
    ? inventoryRows.map((row): CliNodeOperationInventoryEntry => {
        if (row.length === 2) {
          return { classification: classifications[row[0]], method: row[1] };
        }
        if (row.length === 3) {
          return {
            classification: classifications[row[0]],
            method: row[1],
            sdkOperation: row[2],
          };
        }
        return {
          additionalUsageClassifications:
            row[4] === undefined ? [] : [classifications[row[0]]],
          additionalUsages: row[4] === undefined ? [] : [row[4]],
          classification: classifications[row[0]],
          method: row[1],
          route: routeFromUsage(row[3]),
          sdkOperation: row[2],
          usage: row[3],
        };
      })
    : [];

export const CLI_NODE_OPERATION_USAGE = CLI_NODE_OPERATION_INVENTORY.flatMap(
  (entry) => ("usage" in entry ? [entry.usage, ...entry.additionalUsages] : []),
);

void test("help registry availability matches the executable operation inventory", () => {
  assert.deepEqual(HELP_USAGE, [
    ...AGENT_HELP_USAGE,
    ...CLI_NODE_OPERATION_USAGE,
    "maia [--json] version",
    ...RECOVERY_HELP_USAGE,
  ]);
  const rows = CLI_NODE_OPERATION_INVENTORY.flatMap((entry) =>
    "usage" in entry
      ? [
          { classification: entry.classification, usage: entry.usage },
          ...entry.additionalUsages.map((usage, index) => ({
            classification:
              entry.additionalUsageClassifications[index] ??
              entry.classification,
            usage,
          })),
        ]
      : [],
  );
  assert.deepEqual(
    rows.map((entry) => helpUsageAvailability(entry.usage)),
    rows.map((entry) =>
      entry.classification === "callable_foundation"
        ? "implemented"
        : "source_implemented_candidate",
    ),
  );
  assert.equal(helpUsageAvailability("maia [--json] version"), "implemented");
});
