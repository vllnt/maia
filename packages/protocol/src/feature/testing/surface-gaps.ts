import type {
  MaiaFeatureOperationMethod,
  MaiaRegisteredFeatureOperation,
} from "../registry.js";

/**
 * Why an operation has no CLI command, or a paired client may not call it:
 * one kind from this fixed list (D-354).
 * - `access-setup`: it changes who reaches the Node (D-230, D-340).
 * - `desktop-app`: the Desktop app alone calls it, for voice and the Node's lifecycle.
 * - `node-internal`: orchestration that a Session's own credential, a coordinator or a worker drives; no person's screen calls it.
 * - `pending-ask`: nobody has reviewed it for that surface yet; `ask` names the work.
 * - `release-disabled`: no release enables it, so no surface offers it.
 * - `secret-entry`: it carries a secret value in, entered on the Node's machine alone (D-356).
 */
type MaiaSurfaceGapKind =
  | "access-setup"
  | "desktop-app"
  | "node-internal"
  | "pending-ask"
  | "release-disabled"
  | "secret-entry";

/** `ask` is the open request to close the gap. */
type MaiaSurfaceGapRow = readonly [
  operation: MaiaFeatureOperationMethod,
  kind: MaiaSurfaceGapKind,
  ask?: `SP-R${number}`,
];

/** Every operation whose descriptor has `cli: false` or `paired: false`. */
type MaiaSurfaceGapOperation = Extract<
  MaiaRegisteredFeatureOperation,
  | { readonly projections: { readonly cli: false } }
  | { readonly projections: { readonly paired: false } }
>["method"];

/**
 * The named exception for each operation a person cannot use from the CLI or
 * from a paired client (D-354). `scripts/quality/registry-parity.mjs` reads
 * this file: it fails a missing, repeated or stale row with the fix and prints
 * each reason in its inventory. No program reads a reason at run time, so the
 * table sits in `testing/`: no build emits it and lint refuses a production
 * import of it (D-367).
 */
export const MAIA_SURFACE_GAPS = [
  ["connection.capacity.set", "pending-ask", "SP-R21"],
  ["connection.create", "pending-ask", "SP-R21"],
  ["connection.gateway.create", "secret-entry", "SP-R21"],
  ["connection.login.start", "pending-ask", "SP-R21"],
  ["connection.state.set", "pending-ask", "SP-R21"],
  ["container.create.confirm", "pending-ask", "SP-R37"],
  ["container.create.preview", "pending-ask", "SP-R37"],
  ["container.rename.confirm", "pending-ask", "SP-R37"],
  ["container.rename.preview", "pending-ask", "SP-R37"],
  ["execution.checkpoint.create", "pending-ask", "SP-R35"],
  ["execution.command.run", "pending-ask", "SP-R39"],
  ["execution.file.read", "pending-ask", "SP-R5"],
  ["execution.placement.create", "node-internal"],
  ["execution.relocation.apply", "pending-ask", "SP-R39"],
  ["execution.relocation.plan", "pending-ask", "SP-R39"],
  ["execution.relocation.reconcile", "node-internal"],
  ["execution.worktree.create", "node-internal"],
  ["execution.worktree.import", "pending-ask", "SP-R21"],
  ["execution.worktree.reconcile", "node-internal"],
  ["execution.worktree.remove.apply", "pending-ask", "SP-R39"],
  ["execution.worktree.remove.plan", "pending-ask", "SP-R39"],
  ["hold.place.confirm", "pending-ask", "SP-R18"],
  ["hold.place.preview", "pending-ask", "SP-R18"],
  ["hold.release.confirm", "pending-ask", "SP-R18"],
  ["hold.release.preview", "pending-ask", "SP-R18"],
  ["inbox.respond", "pending-ask", "SP-R10"],
  ["inbox.settle", "pending-ask", "SP-R10"],
  ["inbox.snooze", "pending-ask", "SP-R10"],
  ["integration.apply.antigravity", "pending-ask", "SP-R28"],
  ["integration.apply.claude-code", "pending-ask", "SP-R28"],
  ["integration.apply.codex", "pending-ask", "SP-R28"],
  ["integration.apply.grok-cli", "pending-ask", "SP-R28"],
  ["integration.apply.maia-agent", "pending-ask", "SP-R28"],
  ["integration.apply.pi", "pending-ask", "SP-R28"],
  ["integration.apply.pi-rpc", "release-disabled"],
  ["integration.plan.antigravity", "pending-ask", "SP-R28"],
  ["integration.plan.claude-code", "pending-ask", "SP-R28"],
  ["integration.plan.codex", "pending-ask", "SP-R28"],
  ["integration.plan.grok-cli", "pending-ask", "SP-R28"],
  ["integration.plan.maia-agent", "pending-ask", "SP-R28"],
  ["integration.plan.pi", "pending-ask", "SP-R28"],
  ["integration.plan.pi-rpc", "release-disabled"],
  ["integration.remove.antigravity", "pending-ask", "SP-R28"],
  ["integration.remove.claude-code", "pending-ask", "SP-R28"],
  ["integration.remove.codex", "pending-ask", "SP-R28"],
  ["integration.remove.grok-cli", "pending-ask", "SP-R28"],
  ["integration.remove.maia-agent", "pending-ask", "SP-R28"],
  ["integration.remove.pi", "pending-ask", "SP-R28"],
  ["integration.remove.pi-rpc", "release-disabled"],
  ["integration.status.pi-rpc", "release-disabled"],
  ["interaction.create", "pending-ask", "SP-R38"],
  ["monitor.bootstrap.create", "access-setup"],
  ["node.pairing.confirm", "access-setup", "SP-R19"],
  ["node.pairing.preview", "access-setup", "SP-R19"],
  ["node.pairing.redeem", "access-setup", "SP-R19"],
  ["node.principal.confirm", "access-setup", "SP-R19"],
  ["node.principal.preview", "access-setup", "SP-R19"],
  ["node.principal.show", "access-setup", "SP-R19"],
  ["node.reach.confirm", "access-setup", "SP-R19"],
  ["node.reach.preview", "access-setup", "SP-R19"],
  ["node.remote.install.confirm", "pending-ask", "SP-R19"],
  ["node.remote.install.preview", "pending-ask", "SP-R19"],
  ["node.remote.register.confirm", "pending-ask", "SP-R19"],
  ["node.remote.register.preview", "pending-ask", "SP-R19"],
  ["node.remote.remove.confirm", "pending-ask", "SP-R19"],
  ["node.remote.remove.preview", "pending-ask", "SP-R19"],
  ["node.shutdown", "desktop-app"],
  ["project.context.record", "pending-ask", "SP-R14"],
  ["project.guard.confirm", "pending-ask", "SP-R13"],
  ["project.guard.preview", "pending-ask", "SP-R13"],
  ["project.knowledge.search", "node-internal"],
  ["project.page.archive", "pending-ask", "SP-R40"],
  ["project.page.create", "pending-ask", "SP-R40"],
  ["project.page.history", "pending-ask", "SP-R40"],
  ["project.page.list", "pending-ask", "SP-R40"],
  ["project.page.patch", "pending-ask", "SP-R40"],
  ["project.page.reorder", "pending-ask", "SP-R40"],
  ["project.page.restore", "pending-ask", "SP-R40"],
  ["project.page.show", "pending-ask", "SP-R40"],
  ["project.rename.confirm", "pending-ask", "SP-R12"],
  ["project.rename.preview", "pending-ask", "SP-R12"],
  ["run.create", "pending-ask", "SP-R38"],
  ["run.dispatch.settle-terminal", "node-internal"],
  ["run.inbox.ack", "node-internal"],
  ["run.inbox.check", "node-internal"],
  ["run.question.cancel", "node-internal"],
  ["run.question.open", "node-internal"],
  ["run.question.reply", "pending-ask", "SP-R38"],
  ["runtime.probe", "release-disabled"],
  ["secret.request", "node-internal"],
  ["secret.set.confirm", "secret-entry", "SP-R27"],
  ["secret.set.preview", "secret-entry", "SP-R27"],
  ["session.agent-permission.confirm", "pending-ask", "SP-R38"],
  ["session.agent-permission.preview", "pending-ask", "SP-R38"],
  ["session.command.confirm", "pending-ask", "SP-R16"],
  ["session.command.list", "pending-ask", "SP-R16"],
  ["session.command.preview", "pending-ask", "SP-R16"],
  ["session.command.send", "node-internal"],
  ["session.detach.confirm", "pending-ask", "SP-R38"],
  ["session.detach.preview", "pending-ask", "SP-R38"],
  ["session.inbox.ack", "node-internal"],
  ["session.inbox.check", "node-internal"],
  ["session.message.send", "pending-ask", "SP-R38"],
  ["session.pause.confirm", "pending-ask", "SP-R38"],
  ["session.pause.preview", "pending-ask", "SP-R38"],
  ["session.setup.confirm", "pending-ask", "SP-R38"],
  ["session.setup.preview", "pending-ask", "SP-R38"],
  ["session.spawn-caps.confirm", "pending-ask", "SP-R38"],
  ["session.spawn-caps.preview", "pending-ask", "SP-R38"],
  ["terminal.controller.renew", "release-disabled"],
  ["terminal.mutation.reconcile", "release-disabled"],
  ["terminal.observer.attach", "release-disabled"],
  ["terminal.observer.check", "release-disabled"],
  ["terminal.observer.detach", "release-disabled"],
  ["terminal.observer.resync", "release-disabled"],
  ["terminal.session.delete", "release-disabled"],
  ["terminal.session.restart", "release-disabled"],
  ["voice.managed-turn.confirm", "desktop-app"],
  ["voice.managed-turn.preview", "desktop-app"],
  ["voice.orchestrator.context.show", "desktop-app"],
  ["voice.orchestrator.tool.call", "desktop-app"],
  ["voice.pi.relay", "desktop-app"],
  ["voice.pi.relay.preview", "desktop-app"],
  ["voice.pi.relay.reconcile", "desktop-app"],
  ["workspace.execution.configure", "pending-ask", "SP-R39"],
  ["workspace.membership.attach", "pending-ask", "SP-R14"],
  ["workspace.repository.attach", "pending-ask", "SP-R14"],
] as const satisfies readonly MaiaSurfaceGapRow[];

type MaiaSurfaceGapNamedOperation = (typeof MAIA_SURFACE_GAPS)[number][0];

/** `MAIA_SURFACE_GAPS` names every operation that misses a surface, and no other. */
export const surfaceGapsMatchRegistry: [
  Exclude<MaiaSurfaceGapOperation, MaiaSurfaceGapNamedOperation>,
  Exclude<MaiaSurfaceGapNamedOperation, MaiaSurfaceGapOperation>,
] extends [never, never]
  ? true
  : never = true;
