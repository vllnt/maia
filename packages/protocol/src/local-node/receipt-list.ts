import type {
  MaiaFeatureOperationMethod,
  MaiaRegisteredFeatureOperation,
} from "../feature/index.js";

import {
  LOCAL_NODE_REQUEST_METHODS,
  type LocalNodeRequestMethod,
} from "./node-api/index.js";

/**
 * The methods `receipt.list` filters on: every method that records a receipt
 * under its own method, sorted. TypeScript checks below that it holds each
 * method whose descriptor sets `policy.ownReceipt` and no other. The list is
 * static so the request schema, and every client that decodes it, does not
 * carry the feature descriptors.
 */
export const RECEIPT_LIST_FILTER_METHODS = [
  "agents.change.confirm",
  "approval.respond",
  "board.message.post",
  "board.message.reply",
  "board.task.assign",
  "board.task.cancel",
  "board.task.claim",
  "board.task.complete",
  "board.task.create",
  "board.task.delegate.confirm",
  "board.task.fail",
  "board.task.needs.replace",
  "board.task.plan",
  "board.task.promote",
  "board.task.release",
  "board.task.renew",
  "board.task.reopen",
  "board.task.update",
  "browser.act",
  "browser.close",
  "browser.navigate",
  "browser.open",
  "browser.preview.start",
  "browser.preview.stop",
  "browser.screenshot",
  "connection.capacity.set",
  "connection.create",
  "connection.gateway.create",
  "connection.github.create",
  "connection.github.revoke",
  "connection.grant.set.confirm",
  "connection.login.complete",
  "connection.login.start",
  "connection.pool.set.confirm",
  "connection.state.set",
  "connection.upkeep.confirm",
  "container.create.confirm",
  "container.rename.confirm",
  "editor.open",
  "execution.checkpoint.create",
  "execution.command.run",
  "execution.file.read",
  "execution.placement.create",
  "execution.relocation.apply",
  "execution.relocation.reconcile",
  "execution.worktree.create",
  "execution.worktree.import",
  "execution.worktree.reconcile",
  "execution.worktree.remove.apply",
  "goal.clear",
  "goal.mark",
  "goal.set",
  "goal.transition",
  "goal.update",
  "harness.install.confirm",
  "harness.update.confirm",
  "hold.place.confirm",
  "hold.release.confirm",
  "inbox.post",
  "inbox.respond",
  "inbox.settle",
  "inbox.snooze",
  "integration.apply.antigravity",
  "integration.apply.claude-code",
  "integration.apply.codex",
  "integration.apply.grok-cli",
  "integration.apply.maia-agent",
  "integration.apply.pi",
  "integration.apply.pi-rpc",
  "integration.remove.antigravity",
  "integration.remove.claude-code",
  "integration.remove.codex",
  "integration.remove.grok-cli",
  "integration.remove.maia-agent",
  "integration.remove.pi",
  "integration.remove.pi-rpc",
  "interaction.cancel",
  "interaction.create",
  "interaction.respond",
  "mcp.servers.change.confirm",
  "node.pairing.confirm",
  "node.pairing.redeem",
  "node.principal.confirm",
  "node.reach.confirm",
  "node.remote.install.confirm",
  "node.remote.register.confirm",
  "node.remote.remove.confirm",
  "node.snapshot.restore.confirm",
  "node.update.apply.confirm",
  "node.update.pause",
  "node.update.policy.set",
  "node.update.resume",
  "node.update.rollback.confirm",
  "port.lease.acquire",
  "port.lease.release",
  "port.lease.renew",
  "pr.checks.rerun.confirm",
  "pr.link",
  "pr.merge.confirm",
  "pr.unlink",
  "pr.watch",
  "project.archive.confirm",
  "project.context.record",
  "project.create.confirm",
  "project.guard.confirm",
  "project.instructions.change.confirm",
  "project.knowledge.add.commit",
  "project.knowledge.remove.confirm",
  "project.links.change.confirm",
  "project.page.archive",
  "project.page.create",
  "project.page.move",
  "project.page.patch",
  "project.page.restore",
  "project.register",
  "project.rename.confirm",
  "project.restore.confirm",
  "routine.create.confirm",
  "routine.disable.confirm",
  "routine.move.confirm",
  "routine.pause",
  "routine.resume",
  "routine.run.confirm",
  "routine.trigger.create.confirm",
  "routine.trigger.disable",
  "routine.update.confirm",
  "run.create",
  "run.dispatch.settle-terminal",
  "run.inbox.ack",
  "run.ledger.create",
  "run.ledger.task.dispatch",
  "run.ledger.task.settle",
  "run.question.cancel",
  "run.question.open",
  "run.question.reply",
  "secret.http",
  "secret.request",
  "secret.set.confirm",
  "session.adopt.confirm",
  "session.agent-permission.confirm",
  "session.archive",
  "session.background.cancel.confirm",
  "session.background.mark",
  "session.checkpoint.rewind.confirm",
  "session.create",
  "session.detach.confirm",
  "session.git.ship.confirm",
  "session.inbox.ack",
  "session.message.send",
  "session.pause.confirm",
  "session.pin",
  "session.read.mark",
  "session.rename",
  "session.resume",
  "session.settings.set",
  "session.setup.confirm",
  "session.snooze.clear",
  "session.snooze.set",
  "session.spawn-caps.confirm",
  "session.spawn.record",
  "session.start",
  "session.stop",
  "session.switch.confirm",
  "session.tools.set.confirm",
  "session.unarchive",
  "session.usage-limit.set",
  "skills.sync.confirm",
  "team-workspace.bootstrap.apply",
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
  "trigger.cancel",
  "trigger.create",
  "turn.cancel",
  "turn.interrupt",
  "turn.queue.edit",
  "turn.queue.promote",
  "turn.send",
  "voice.pi.relay",
  "webhooks.change.confirm",
  "workspace.execution.configure",
  "workspace.membership.attach",
  "workspace.repository.attach",
  "workspace.select",
] as const satisfies readonly LocalNodeRequestMethod[];

export type ReceiptListFilterMethod =
  (typeof RECEIPT_LIST_FILTER_METHODS)[number];
type ReceiptListNonFilterMethod = Exclude<
  LocalNodeRequestMethod,
  ReceiptListFilterMethod
>;

const isNonFilterMethod = (
  method: LocalNodeRequestMethod,
): method is ReceiptListNonFilterMethod =>
  !(RECEIPT_LIST_FILTER_METHODS as readonly string[]).includes(method);

/**
 * Every other method, in catalog order. System setup returns the
 * connection.create and integration.apply receipts it caused; voice managed
 * confirmation returns the original turn.send receipt. Neither is filterable
 * under its own method, and `receipt.list` refuses a filter on them.
 */
export const RECEIPT_LIST_NON_FILTER_METHODS: readonly ReceiptListNonFilterMethod[] =
  LOCAL_NODE_REQUEST_METHODS.filter(isNonFilterMethod);

type OwnReceiptMethod = Extract<
  MaiaRegisteredFeatureOperation,
  { readonly policy: { readonly ownReceipt: true } }
>["method"];
type OtherReceiptMethod = Exclude<MaiaFeatureOperationMethod, OwnReceiptMethod>;

/** Every method that records its own receipt is filterable. */
export const receiptListHasEveryOwnReceipt: [
  Exclude<OwnReceiptMethod, ReceiptListFilterMethod>,
] extends [never]
  ? true
  : never = true;
/** No method that records no receipt of its own is filterable. */
export const receiptListHasNoOtherReceipt: [
  Extract<OtherReceiptMethod, ReceiptListFilterMethod>,
] extends [never]
  ? true
  : never = true;
