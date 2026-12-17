import type {
  MaiaFeatureOperationMethod,
  MaiaRegisteredFeatureOperation,
} from "../registry.js";

/**
 * Who owns each kind of gap and what keeps it (D-354). A structural kind
 * stays while the decision it names stands. A temporary kind names the UTC
 * day (`YYYY-MM-DD`) on which its owner next reviews every row of that
 * kind, at most 90 days ahead; past that day
 * `scripts/quality/registry-parity.mjs` fails until the owner closes the
 * rows or sets the next review day. A review day is not a removal promise.
 */
type MaiaGapKindPolicies = Readonly<
  Record<
    string,
    | {
        readonly decision: `D-${string}`;
        readonly owner: MaiaGapOwner;
        readonly review?: never;
      }
    | {
        readonly decision?: never;
        readonly owner: MaiaGapOwner;
        readonly review: `20${string}`;
      }
  >
>;

/** The maintainers roles that own a kind of gap. */
type MaiaGapOwner =
  "Desktop maintainers" | "Node maintainers" | "release maintainers";

/**
 * Why an operation has no CLI command, or a paired client may not call it:
 * one kind from this fixed list.
 * - `access-setup`: it changes who reaches the Node (D-230, D-340).
 * - `desktop-app`: the Desktop app alone calls it, for voice and the Node's lifecycle (D-051, D-076).
 * - `node-internal`: orchestration that a Session's own credential, a coordinator or a worker drives; no person's screen calls it (D-031).
 * - `pending-ask`: nobody has reviewed it for that surface yet; `ask` names the work, a runtime ask the Node takes first.
 * - `release-disabled`: no release enables it, so no surface offers it.
 * - `secret-entry`: it carries a secret value in, entered on the Node's machine alone (D-356).
 */
export const MAIA_SURFACE_GAP_KINDS = {
  "access-setup": { decision: "D-230, D-340", owner: "Node maintainers" },
  "desktop-app": { decision: "D-051, D-076", owner: "Desktop maintainers" },
  "node-internal": { decision: "D-031", owner: "Node maintainers" },
  "pending-ask": { owner: "Node maintainers", review: "2027-01-11" },
  "release-disabled": { owner: "release maintainers", review: "2027-01-11" },
  "secret-entry": { decision: "D-356", owner: "Node maintainers" },
} as const satisfies MaiaGapKindPolicies;

type MaiaSurfaceGapKind = keyof typeof MAIA_SURFACE_GAP_KINDS;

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
  ["inbox.post", "node-internal"],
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
  ["mcp.servers.change.confirm", "pending-ask", "SP-R28"],
  ["mcp.servers.change.preview", "pending-ask", "SP-R28"],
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
  ["node.snapshot.create", "pending-ask", "SP-R19"],
  ["node.snapshot.restore.confirm", "pending-ask", "SP-R19"],
  ["node.snapshot.restore.preview", "pending-ask", "SP-R19"],
  ["project.archive.confirm", "pending-ask", "SP-R12"],
  ["project.archive.preview", "pending-ask", "SP-R12"],
  ["project.context.record", "pending-ask", "SP-R14"],
  ["project.guard.confirm", "pending-ask", "SP-R13"],
  ["project.guard.preview", "pending-ask", "SP-R13"],
  ["project.knowledge.search", "node-internal"],
  ["project.rename.confirm", "pending-ask", "SP-R12"],
  ["project.rename.preview", "pending-ask", "SP-R12"],
  ["project.restore.confirm", "pending-ask", "SP-R12"],
  ["project.restore.preview", "pending-ask", "SP-R12"],
  ["run.create", "pending-ask", "SP-R38"],
  ["run.dispatch.settle-terminal", "node-internal"],
  ["run.inbox.ack", "node-internal"],
  ["run.inbox.check", "node-internal"],
  ["run.question.cancel", "node-internal"],
  ["run.question.open", "node-internal"],
  ["run.question.reply", "pending-ask", "SP-R38"],
  ["runtime.probe", "release-disabled"],
  ["secret.http", "node-internal"],
  ["secret.reference", "node-internal"],
  ["secret.request", "node-internal"],
  ["secret.set.confirm", "secret-entry", "SP-R27"],
  ["secret.set.preview", "secret-entry", "SP-R27"],
  ["session.agent-permission.confirm", "pending-ask", "SP-R38"],
  ["session.agent-permission.preview", "pending-ask", "SP-R38"],
  ["session.background.mark", "node-internal"],
  ["session.checkpoint.list", "pending-ask", "SP-R38"],
  ["session.checkpoint.rewind.confirm", "pending-ask", "SP-R38"],
  ["session.checkpoint.rewind.preview", "pending-ask", "SP-R38"],
  ["session.command.send", "node-internal"],
  ["session.detach.confirm", "pending-ask", "SP-R38"],
  ["session.detach.preview", "pending-ask", "SP-R38"],
  ["session.inbox.ack", "node-internal"],
  ["session.inbox.check", "node-internal"],
  ["session.message.send", "pending-ask", "SP-R38"],
  ["session.setup.confirm", "pending-ask", "SP-R38"],
  ["session.setup.preview", "pending-ask", "SP-R38"],
  ["session.spawn-caps.confirm", "pending-ask", "SP-R38"],
  ["session.spawn-caps.preview", "pending-ask", "SP-R38"],
  ["session.tools.set.confirm", "pending-ask", "SP-R38"],
  ["session.tools.set.preview", "pending-ask", "SP-R38"],
  ["session.tools.show", "pending-ask", "SP-R38"],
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

/**
 * Why a person's operation has no Session tool yet (TOOLS-PARITY), with its
 * owner and decision or review day as for the surface gap kinds:
 * - `access-setup`: it changes who reaches the Node (D-230, D-340).
 * - `pending`: nobody has given agents a tool for it yet; the Node owns Session tool projections.
 * - `person-surface`: it serves a person's own voice on the Desktop app (D-051).
 */
export const MAIA_AGENT_TOOL_GAP_KINDS = {
  "access-setup": { decision: "D-230, D-340", owner: "Node maintainers" },
  pending: { owner: "Node maintainers", review: "2027-01-11" },
  "person-surface": { decision: "D-051", owner: "Desktop maintainers" },
} as const satisfies MaiaGapKindPolicies;

type MaiaAgentToolGapKind = keyof typeof MAIA_AGENT_TOOL_GAP_KINDS;

/**
 * The named exception for each operation a person reaches from the CLI or
 * Desktop that no Session tool projects and whose agent exposure does not
 * keep it for people. `scripts/quality/registry-parity.mjs` (B4) fails a
 * missing, repeated or stale row, so the table shrinks as agents get tools
 * and never grows unseen.
 */
export const MAIA_AGENT_TOOL_GAPS = [
  ["agents.detect", "pending"],
  ["agents.list", "pending"],
  ["agents.show", "pending"],
  ["board.task.assign", "pending"],
  ["board.task.cancel", "pending"],
  ["board.task.needs.replace", "pending"],
  ["board.task.plan", "pending"],
  ["board.task.promote", "pending"],
  ["board.task.reopen", "pending"],
  ["board.task.update", "pending"],
  ["connection.detect", "pending"],
  ["connection.executors.list", "pending"],
  ["connection.executors.show", "pending"],
  ["connection.github.show", "pending"],
  ["connection.grant.list", "pending"],
  ["connection.list", "pending"],
  ["connection.models.list", "pending"],
  ["connection.pool.list", "pending"],
  ["connection.show", "pending"],
  ["connection.upkeep.refresh", "pending"],
  ["connection.usage.show", "pending"],
  ["container.index.list", "pending"],
  ["container.list", "pending"],
  ["container.show", "pending"],
  ["discovery.sessions.list", "pending"],
  ["events.read", "pending"],
  ["execution.catalog.get", "pending"],
  ["execution.checkpoint.create", "pending"],
  ["execution.checkpoint.show", "pending"],
  ["execution.command.run", "pending"],
  ["execution.file.read", "pending"],
  ["execution.placement.create", "pending"],
  ["execution.placement.show", "pending"],
  ["execution.relocation.plan", "pending"],
  ["execution.relocation.reconcile", "pending"],
  ["execution.relocation.show", "pending"],
  ["execution.worktree.create", "pending"],
  ["execution.worktree.import", "pending"],
  ["execution.worktree.reconcile", "pending"],
  ["execution.worktree.remove.plan", "pending"],
  ["execution.worktree.status", "pending"],
  ["harness.installed.list", "pending"],
  ["inbox.list", "pending"],
  ["inbox.show", "pending"],
  ["integration.plan.antigravity", "pending"],
  ["integration.plan.claude-code", "pending"],
  ["integration.plan.codex", "pending"],
  ["integration.plan.grok-cli", "pending"],
  ["integration.plan.maia-agent", "pending"],
  ["integration.plan.pi", "pending"],
  ["mcp.servers.list", "pending"],
  ["integration.status.antigravity", "pending"],
  ["integration.status.claude-code", "pending"],
  ["integration.status.codex", "pending"],
  ["integration.status.grok-cli", "pending"],
  ["integration.status.maia-agent", "pending"],
  ["integration.status.pi", "pending"],
  ["monitor.bootstrap.create", "access-setup"],
  ["node.remote.list", "pending"],
  ["node.update.check", "pending"],
  ["node.update.pause", "pending"],
  ["node.update.policy.get", "pending"],
  ["node.update.policy.set", "pending"],
  ["node.update.resume", "pending"],
  ["node.update.show", "pending"],
  ["node.update.status", "pending"],
  ["project.context.list", "pending"],
  ["project.context.record", "pending"],
  ["project.context.show", "pending"],
  ["project.discover", "pending"],
  ["project.knowledge.list", "pending"],
  ["project.links.list", "pending"],
  ["project.list", "pending"],
  ["project.register", "pending"],
  ["project.show", "pending"],
  ["project.tool-rules.show", "pending"],
  ["provider.pool.list", "pending"],
  ["receipt.get", "pending"],
  ["receipt.list", "pending"],
  ["reference.resolve", "pending"],
  ["routine.trigger.list", "pending"],
  ["run.create", "pending"],
  ["run.dispatch.settle-terminal", "pending"],
  ["run.dispatch.show", "pending"],
  ["run.inbox.ack", "pending"],
  ["run.inbox.check", "pending"],
  ["run.ledger.create", "pending"],
  ["run.ledger.list", "pending"],
  ["run.ledger.task.dispatch", "pending"],
  ["run.ledger.task.list", "pending"],
  ["run.ledger.task.settle", "pending"],
  ["run.ledger.task.show", "pending"],
  ["run.list", "pending"],
  ["run.question.cancel", "pending"],
  ["run.question.open", "pending"],
  ["run.question.reply", "pending"],
  ["run.show", "pending"],
  ["run.task.list", "pending"],
  ["run.task.show", "pending"],
  ["session.archive", "pending"],
  ["session.checkpoint.list", "pending"],
  ["session.command.list", "pending"],
  ["session.defaults.show", "pending"],
  ["session.diff", "pending"],
  ["session.events.list", "pending"],
  ["session.git.status", "pending"],
  ["session.history.read", "pending"],
  ["session.observe", "pending"],
  ["session.pin", "pending"],
  ["session.placement.show", "pending"],
  ["session.rename", "pending"],
  ["session.resume", "pending"],
  ["session.settings.set", "pending"],
  ["session.spawn-caps.show", "pending"],
  ["session.spawn.record", "pending"],
  ["session.unarchive", "pending"],
  ["session.usage-limit.set", "pending"],
  ["session.wait", "pending"],
  ["source-control.status", "pending"],
  ["source-control.repositories.list", "pending"],
  ["terminal.controller.acquire", "pending"],
  ["terminal.controller.release", "pending"],
  ["terminal.controller.request", "pending"],
  ["terminal.controller.request.show", "pending"],
  ["terminal.create", "pending"],
  ["terminal.events.list", "pending"],
  ["terminal.input.write", "pending"],
  ["terminal.list", "pending"],
  ["terminal.read", "pending"],
  ["terminal.screen", "pending"],
  ["terminal.session.close", "pending"],
  ["terminal.session.resize", "pending"],
  ["terminal.session.signal", "pending"],
  ["terminal.show", "pending"],
  ["terminal.wait", "pending"],
  ["turn.attachment.policy", "pending"],
  ["turn.attachment.read", "pending"],
  ["turn.interrupt", "pending"],
  ["turn.wait", "pending"],
  ["voice.managed-turn.preview", "person-surface"],
  ["voice.orchestrator.context.show", "person-surface"],
  ["voice.orchestrator.tool.call", "person-surface"],
  ["voice.pi.relay.preview", "person-surface"],
  ["voice.pi.relay.reconcile", "person-surface"],
  ["webhooks.deliveries", "pending"],
  ["webhooks.list", "pending"],
  ["workspace.branches.list", "pending"],
  ["workspace.code-host.access.show", "pending"],
  ["workspace.code-host.issues.list", "pending"],
  ["workspace.code-host.pull-requests.list", "pending"],
  ["workspace.code-host.show", "pending"],
  ["workspace.context.show", "pending"],
  ["workspace.execution.configure", "pending"],
  ["workspace.execution.show", "pending"],
  ["workspace.list", "pending"],
  ["workspace.membership.attach", "pending"],
  ["workspace.repository.attach", "pending"],
  ["workspace.select", "pending"],
  ["workspace.show", "pending"],
] as const satisfies readonly (readonly [
  MaiaFeatureOperationMethod,
  MaiaAgentToolGapKind,
])[];
