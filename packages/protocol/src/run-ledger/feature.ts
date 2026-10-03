import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** A coordinator's Run ledger: a task graph dispatched to executor Sessions. */
export const RUN_LEDGER_FEATURE_OPERATIONS = [
  {
    method: "run.ledger.create",
    nodeHandler: "runLedger",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["receipt", "task"],
    projections: {
      cli: "maia [--json] [--profile <name>] run ledger create <workspace-id> --graph-stdin [--command-id <id>]",
      coordinator: {
        description:
          "Record a Run ledger: a task graph (tasks[].clientKey, dependsOn, objective) in a Workspace whose tasks you dispatch to executor Sessions. Choose a unique commandId and reuse it to retry.",
        destructive: false,
        readOnly: false,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "createRunLedger" },
  },
  {
    method: "run.ledger.list",
    nodeHandler: "runLedger",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] run ledger list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
      coordinator: {
        description:
          "List a Workspace's Run ledgers with their state and task counts, to find your Run again after a restart. Next page: afterCursor set to the result nextCursor.",
        destructive: false,
        readOnly: true,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listRunLedgers" },
  },
  {
    method: "run.ledger.task.list",
    nodeHandler: "runLedger",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] run ledger task list <run-id> [--ready]",
      coordinator: {
        description:
          "List a Run's tasks with state (blocked, ready, active, succeeded, stopped), revision and dispatches (Session, turn). Set ready to true for exactly the tasks a dispatch accepts now. This is the coordinator's whole state.",
        destructive: false,
        readOnly: true,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listRunLedgerTasks" },
  },
  {
    method: "run.ledger.task.show",
    nodeHandler: "runLedger",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] run ledger task show <run-id> <task-id>",
      coordinator: {
        description:
          "Show one task with its objective and every dispatch's settlement evidence.",
        destructive: false,
        readOnly: true,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showRunLedgerTask" },
  },
  {
    method: "run.ledger.task.dispatch",
    nodeHandler: "runLedger",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "message", "receipt", "task"],
    projections: {
      cli: "maia [--json] [--profile <name>] run ledger task dispatch <run-id> <task-id> --session <session-id> --expected-task-revision <revision> --expected-session-revision <revision> [--command-id <id>]",
      coordinator: {
        description:
          "Dispatch a ready task to a running codex-cli or claude-code Session in the Run's Workspace: the Node queues the task objective as a turn at the task's and Session's current revisions. Wait on the returned turn. Reuse commandId to retry.",
        destructive: false,
        readOnly: false,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "dispatchRunLedgerTask" },
  },
  {
    method: "run.ledger.task.settle",
    nodeHandler: "runLedger",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt", "task"],
    projections: {
      cli: "maia [--json] [--profile <name>] run ledger task settle <run-id> <task-id> --session <session-id> --outcome <succeeded|failed> --expected-task-revision <revision> --evidence-stdin [--turn <turn-id>] [--command-id <id>]",
      coordinator: {
        description:
          'Settle a task\'s active dispatch once its turn settled: outcome "succeeded" (needs a completed turn) or "failed", the dispatch Session, optional later turnId and evidence. A third failed dispatch stops the task. Reuse commandId to retry.',
        destructive: false,
        readOnly: false,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "settleRunLedgerTask" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const RUN_LEDGER_FEATURE: MaiaOperationsFeature<
  "run-ledger",
  typeof RUN_LEDGER_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "run-ledger",
  operations: RUN_LEDGER_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/run-ledger/v1",
});
