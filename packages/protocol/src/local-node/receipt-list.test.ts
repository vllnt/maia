import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";

import { LOCAL_NODE_REQUEST_METHODS } from "./node-api/index.js";
import {
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
  receiptListFilterIsDisjoint,
  receiptListInventoryIsUndescribed,
  receiptListMethodCatalogIsPartitioned,
} from "./receipt-list.js";

/** The reviewed receipt-list filter that the descriptors and residual inventory reproduce. */
const REVIEWED_RECEIPT_LIST_FILTER_METHODS = [
  "approval.respond",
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
  "interaction.cancel",
  "interaction.create",
  "interaction.respond",
  "node.remote.install.confirm",
  "node.remote.remove.confirm",
  "port.lease.acquire",
  "port.lease.release",
  "port.lease.renew",
  "project.context.record",
  "project.create.confirm",
  "project.guard.confirm",
  "project.register",
  "project.rename.confirm",
  "run.create",
  "run.dispatch.settle-terminal",
  "run.inbox.ack",
  "run.ledger.create",
  "run.ledger.task.dispatch",
  "run.ledger.task.settle",
  "run.question.cancel",
  "run.question.open",
  "run.question.reply",
  "session.adopt.confirm",
  "session.agent-permission.confirm",
  "session.archive",
  "session.create",
  "session.inbox.ack",
  "session.message.send",
  "session.rename",
  "session.resume",
  "session.spawn",
  "session.start",
  "session.stop",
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
];

describe("receipt list method partition", () => {
  it("derives exactly the reviewed filter and its complement", () => {
    expect([
      receiptListMethodCatalogIsPartitioned,
      receiptListFilterIsDisjoint,
      receiptListInventoryIsUndescribed,
    ]).toEqual([true, true, true]);
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      REVIEWED_RECEIPT_LIST_FILTER_METHODS,
    );
    expect(RECEIPT_LIST_FILTER_METHODS).toHaveLength(80);
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toHaveLength(96);
    expect(
      [
        ...RECEIPT_LIST_FILTER_METHODS,
        ...RECEIPT_LIST_NON_FILTER_METHODS,
      ].toSorted(),
    ).toEqual([...LOCAL_NODE_REQUEST_METHODS].toSorted());
    expect(
      new Set([
        ...RECEIPT_LIST_FILTER_METHODS,
        ...RECEIPT_LIST_NON_FILTER_METHODS,
      ]).size,
    ).toBe(LOCAL_NODE_REQUEST_METHODS.length);
  });

  it("classifies a described method by its own receipt, not its risk or receipt label", () => {
    MAIA_FEATURE_OPERATIONS.forEach(({ method, policy }) => {
      expect([
        method,
        (RECEIPT_LIST_FILTER_METHODS as readonly string[]).includes(method),
      ]).toEqual([method, policy.ownReceipt]);
    });
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("approval.respond");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "connection.system.confirm",
        "voice.managed-turn.confirm",
        "voice.pi.relay.reconcile",
      ]),
    );
    expect(
      MAIA_FEATURE_OPERATIONS.filter(
        ({ policy }) => policy.receipt === "required" && !policy.ownReceipt,
      ).map(({ method }) => method),
    ).toEqual(["voice.managed-turn.confirm", "connection.system.confirm"]);
  });
});
