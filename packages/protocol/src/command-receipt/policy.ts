import type { LocalNodeRequestMethod } from "../local-node/methods.js";

export const DEFAULT_RECEIPT_LIST_PAGE_SIZE = 8;
export const MAX_RECEIPT_LIST_PAGE_SIZE = 32;
export const MAX_RECEIPT_LIST_RESULT_BYTES = 64 * 1024;

export const RECEIPT_LIST_FILTER_METHODS = [
  "connection.create",
  "connection.state.set",
  "container.create.confirm",
  "container.rename.confirm",
  "execution.command.run",
  "execution.file.read",
  "execution.checkpoint.create",
  "execution.placement.create",
  "execution.relocation.apply",
  "execution.relocation.reconcile",
  "execution.worktree.create",
  "execution.worktree.import",
  "execution.worktree.reconcile",
  "execution.worktree.remove.apply",
  "integration.apply.claude-code",
  "integration.apply.codex",
  "integration.apply.pi-rpc",
  "integration.remove.claude-code",
  "integration.remove.codex",
  "integration.remove.pi-rpc",
  "interaction.cancel",
  "interaction.create",
  "interaction.respond",
  "project.context.record",
  "project.create.confirm",
  "project.rename.confirm",
  "project.register",
  "run.create",
  "run.dispatch.settle-terminal",
  "run.inbox.ack",
  "run.question.cancel",
  "run.question.open",
  "run.question.reply",
  "session.agent-permission.confirm",
  "session.create",
  "session.inbox.ack",
  "session.message.send",
  "session.spawn",
  "session.start",
  "terminal.controller.acquire",
  "terminal.controller.release",
  "terminal.controller.renew",
  "terminal.controller.request",
  "terminal.create",
  "terminal.input.write",
  "terminal.mutation.reconcile",
  "terminal.observer.attach",
  "terminal.observer.detach",
  "terminal.session.close",
  "terminal.session.delete",
  "terminal.session.resize",
  "terminal.session.restart",
  "terminal.session.signal",
  "turn.interrupt",
  "turn.send",
  "voice.pi.relay",
  "workspace.execution.configure",
  "workspace.membership.attach",
  "workspace.repository.attach",
  "workspace.select",
] as const satisfies readonly LocalNodeRequestMethod[];

export const RECEIPT_LIST_NON_FILTER_METHODS = [
  "connection.list",
  "connection.show",
  "container.list",
  "container.show",
  "container.create.preview",
  "container.rename.preview",
  "context.show",
  "execution.catalog.get",
  "execution.checkpoint.show",
  "execution.placement.show",
  "execution.relocation.plan",
  "execution.relocation.show",
  "execution.worktree.remove.plan",
  "execution.worktree.status",
  "harness.installed.list",
  "integration.plan.claude-code",
  "integration.plan.codex",
  "integration.plan.pi-rpc",
  "integration.status.claude-code",
  "integration.status.codex",
  "integration.status.pi-rpc",
  "interaction.list",
  "interaction.show",
  "monitor.bootstrap.create",
  "node.shutdown",
  "node.status",
  "presentation.catalog.show",
  "presentation.workspace-directory.show",
  "presentation.project-list.show",
  "presentation.session-list.show",
  "project.context.list",
  "project.context.show",
  "project.create.preview",
  "project.rename.preview",
  "project.list",
  "project.show",
  "provider.pool.list",
  "receipt.get",
  "receipt.list",
  "run.dispatch.show",
  "run.inbox.check",
  "run.list",
  "run.show",
  "run.task.list",
  "run.task.show",
  "runtime.probe",
  "session.agent-permission.preview",
  "session.events.list",
  "session.inbox.check",
  "session.list",
  "session.observe",
  "session.show",
  "terminal.controller.request.show",
  "terminal.events.list",
  "terminal.list",
  "terminal.observer.check",
  "terminal.observer.resync",
  "terminal.read",
  "terminal.show",
  "turn.show",
  "voice.orchestrator.context.show",
  "voice.orchestrator.tool.call",
  // Managed confirmation returns the original turn.send receipt, not a voice receipt.
  "voice.managed-turn.preview",
  "voice.managed-turn.confirm",
  "voice.pi.relay.preview",
  "voice.pi.relay.reconcile",
  "workspace.context.show",
  "workspace.list",
  "workspace.execution.show",
  "workspace.show",
] as const satisfies readonly LocalNodeRequestMethod[];

type ReceiptListFilterMethod = (typeof RECEIPT_LIST_FILTER_METHODS)[number];
type ReceiptListNonFilterMethod =
  (typeof RECEIPT_LIST_NON_FILTER_METHODS)[number];
type ReceiptListMethodPartition =
  ReceiptListFilterMethod | ReceiptListNonFilterMethod;

type AssertExact<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : never
  : never;

export const receiptListMethodCatalogIsPartitioned: AssertExact<
  LocalNodeRequestMethod,
  ReceiptListMethodPartition
> = true;
export const receiptListFilterIsDisjoint: [
  Extract<ReceiptListFilterMethod, ReceiptListNonFilterMethod>,
] extends [never]
  ? true
  : never = true;
