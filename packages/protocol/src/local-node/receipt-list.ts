import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaFeatureOperationMethod,
  type MaiaRegisteredFeatureOperation,
} from "../feature/index.js";

import type { LocalNodeRequestMethod } from "./node-api/index.js";

/**
 * Methods without a feature descriptor that record a receipt under their own
 * method. A method leaves this list when its descriptor lands with
 * `policy.ownReceipt: true`.
 */
const UNDESCRIBED_RECEIPT_LIST_FILTER_METHODS = [
  "connection.capacity.set",
  "connection.create",
  "connection.gateway.create",
  "connection.login.start",
  "connection.state.set",
  "container.create.confirm",
  "container.rename.confirm",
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
  "hold.place.confirm",
  "hold.release.confirm",
  "integration.apply.claude-code",
  "integration.apply.codex",
  "integration.apply.pi-rpc",
  "integration.remove.claude-code",
  "integration.remove.codex",
  "integration.remove.pi-rpc",
  "interaction.create",
  "node.remote.install.confirm",
  "node.remote.remove.confirm",
  "project.context.record",
  "project.guard.confirm",
  "project.rename.confirm",
  "run.create",
  "run.dispatch.settle-terminal",
  "run.inbox.ack",
  "run.question.cancel",
  "run.question.open",
  "run.question.reply",
  "session.agent-permission.confirm",
  "session.inbox.ack",
  "session.message.send",
  "session.spawn",
  "terminal.controller.renew",
  "terminal.mutation.reconcile",
  "terminal.observer.attach",
  "terminal.observer.detach",
  "terminal.session.delete",
  "terminal.session.restart",
  "workspace.execution.configure",
  "workspace.membership.attach",
  "workspace.repository.attach",
] as const satisfies readonly LocalNodeRequestMethod[];

/**
 * Methods without a feature descriptor that record no receipt of their own.
 * System setup returns the connection.create and integration.apply receipts
 * it caused; voice managed confirmation returns the original turn.send
 * receipt. Neither is filterable under its own method.
 */
const UNDESCRIBED_RECEIPT_LIST_NON_FILTER_METHODS = [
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
  "hold.list",
  "hold.place.preview",
  "hold.release.preview",
  "integration.plan.claude-code",
  "integration.plan.codex",
  "integration.plan.pi-rpc",
  "integration.status.claude-code",
  "integration.status.codex",
  "integration.status.pi-rpc",
  "monitor.bootstrap.create",
  "node.remote.install.preview",
  "node.remote.remove.preview",
  "node.shutdown",
  "project.context.list",
  "project.context.show",
  "project.guard.preview",
  "project.rename.preview",
  "provider.pool.list",
  "run.inbox.check",
  "runtime.probe",
  "session.agent-permission.preview",
  "session.inbox.check",
  "terminal.observer.check",
  "terminal.observer.resync",
  "workspace.execution.show",
] as const satisfies readonly LocalNodeRequestMethod[];

type OwnReceiptOperation = Extract<
  MaiaRegisteredFeatureOperation,
  { readonly policy: { readonly ownReceipt: true } }
>;
type OtherReceiptOperation = Extract<
  MaiaRegisteredFeatureOperation,
  { readonly policy: { readonly ownReceipt: false } }
>;
type UndescribedMethod =
  | (typeof UNDESCRIBED_RECEIPT_LIST_FILTER_METHODS)[number]
  | (typeof UNDESCRIBED_RECEIPT_LIST_NON_FILTER_METHODS)[number];

export type ReceiptListFilterMethod =
  | (typeof UNDESCRIBED_RECEIPT_LIST_FILTER_METHODS)[number]
  | OwnReceiptOperation["method"];
type ReceiptListNonFilterMethod =
  | (typeof UNDESCRIBED_RECEIPT_LIST_NON_FILTER_METHODS)[number]
  | OtherReceiptOperation["method"];

const isOwnReceiptOperation = (
  operation: MaiaRegisteredFeatureOperation,
): operation is OwnReceiptOperation => operation.policy.ownReceipt;
const isOtherReceiptOperation = (
  operation: MaiaRegisteredFeatureOperation,
): operation is OtherReceiptOperation => !operation.policy.ownReceipt;

/** The methods `receipt.list` filters on: every method that records its own receipt. */
export const RECEIPT_LIST_FILTER_METHODS: readonly ReceiptListFilterMethod[] = [
  ...MAIA_FEATURE_OPERATIONS.filter(isOwnReceiptOperation).map(
    ({ method }) => method,
  ),
  ...UNDESCRIBED_RECEIPT_LIST_FILTER_METHODS,
].toSorted();

/** Every other method; `receipt.list` refuses a filter on them. */
export const RECEIPT_LIST_NON_FILTER_METHODS: readonly ReceiptListNonFilterMethod[] =
  [
    ...MAIA_FEATURE_OPERATIONS.filter(isOtherReceiptOperation).map(
      ({ method }) => method,
    ),
    ...UNDESCRIBED_RECEIPT_LIST_NON_FILTER_METHODS,
  ].toSorted();

type AssertExact<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : never
  : never;

export const receiptListMethodCatalogIsPartitioned: AssertExact<
  LocalNodeRequestMethod,
  ReceiptListFilterMethod | ReceiptListNonFilterMethod
> = true;
export const receiptListFilterIsDisjoint: [
  Extract<ReceiptListFilterMethod, ReceiptListNonFilterMethod>,
] extends [never]
  ? true
  : never = true;
/** A described method never stays in an undescribed inventory. */
export const receiptListInventoryIsUndescribed: [
  Extract<MaiaFeatureOperationMethod, UndescribedMethod>,
] extends [never]
  ? true
  : never = true;
