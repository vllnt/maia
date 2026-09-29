import {
  NODE_API_HTTP_METHOD,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
} from "./policy.js";

export const LOCAL_NODE_REQUEST_METHODS = [
  "connection.create",
  "connection.list",
  "connection.show",
  "connection.state.set",
  "container.create.confirm",
  "container.create.preview",
  "container.list",
  "container.rename.confirm",
  "container.rename.preview",
  "container.show",
  "context.show",
  "execution.catalog.get",
  "execution.checkpoint.create",
  "execution.checkpoint.show",
  "execution.command.run",
  "execution.file.read",
  "execution.placement.create",
  "execution.placement.show",
  "execution.relocation.apply",
  "execution.relocation.plan",
  "execution.relocation.reconcile",
  "execution.relocation.show",
  "execution.worktree.create",
  "execution.worktree.import",
  "execution.worktree.reconcile",
  "execution.worktree.remove.apply",
  "execution.worktree.remove.plan",
  "execution.worktree.status",
  "harness.installed.list",
  "integration.apply.codex",
  "integration.apply.pi-rpc",
  "integration.plan.codex",
  "integration.plan.pi-rpc",
  "integration.remove.codex",
  "integration.remove.pi-rpc",
  "integration.status.codex",
  "integration.status.pi-rpc",
  "interaction.cancel",
  "interaction.create",
  "interaction.list",
  "interaction.respond",
  "interaction.show",
  "monitor.bootstrap.create",
  "node.shutdown",
  "node.status",
  "presentation.catalog.show",
  "presentation.project-list.show",
  "presentation.session-list.show",
  "presentation.workspace-directory.show",
  "project.context.list",
  "project.context.record",
  "project.context.show",
  "project.create.confirm",
  "project.create.preview",
  "project.list",
  "project.register",
  "project.rename.confirm",
  "project.rename.preview",
  "project.show",
  "provider.pool.list",
  "receipt.get",
  "receipt.list",
  "run.create",
  "run.dispatch.settle-terminal",
  "run.dispatch.show",
  "run.inbox.ack",
  "run.inbox.check",
  "run.list",
  "run.question.cancel",
  "run.question.open",
  "run.question.reply",
  "run.show",
  "run.task.list",
  "run.task.show",
  "runtime.probe",
  "session.agent-permission.confirm",
  "session.agent-permission.preview",
  "session.create",
  "session.events.list",
  "session.inbox.ack",
  "session.inbox.check",
  "session.list",
  "session.message.send",
  "session.observe",
  "session.show",
  "session.spawn",
  "session.start",
  "terminal.controller.acquire",
  "terminal.controller.release",
  "terminal.controller.renew",
  "terminal.controller.request",
  "terminal.controller.request.show",
  "terminal.create",
  "terminal.events.list",
  "terminal.input.write",
  "terminal.list",
  "terminal.mutation.reconcile",
  "terminal.observer.attach",
  "terminal.observer.check",
  "terminal.observer.detach",
  "terminal.observer.resync",
  "terminal.read",
  "terminal.session.close",
  "terminal.session.delete",
  "terminal.session.resize",
  "terminal.session.restart",
  "terminal.session.signal",
  "terminal.show",
  "turn.interrupt",
  "turn.send",
  "turn.show",
  "voice.managed-turn.confirm",
  "voice.managed-turn.preview",
  "voice.orchestrator.context.show",
  "voice.orchestrator.tool.call",
  "voice.pi.relay",
  "voice.pi.relay.preview",
  "voice.pi.relay.reconcile",
  "workspace.context.show",
  "workspace.execution.configure",
  "workspace.execution.show",
  "workspace.list",
  "workspace.membership.attach",
  "workspace.repository.attach",
  "workspace.select",
  "workspace.show",
] as const;

export type LocalNodeRequestMethod =
  (typeof LOCAL_NODE_REQUEST_METHODS)[number];

/** Definition request eligibility, not implemented tools or execution grants.
 * Each new canonical method requires an explicit review here. */
/* eslint-disable @typescript-eslint/naming-convention -- Canonical wire operation IDs are exact registry keys. */
export const LOCAL_NODE_METHOD_EXPOSURE = /* @__PURE__ */ Object.freeze({
  "connection.create": "human-only",
  "connection.list": "unsupported",
  "connection.show": "unsupported",
  "connection.state.set": "human-only",
  "container.create.confirm": "human-only",
  "container.create.preview": "human-only",
  "container.list": "unsupported",
  "container.rename.confirm": "human-only",
  "container.rename.preview": "human-only",
  "container.show": "unsupported",
  "context.show": "unsupported",
  "execution.catalog.get": "unsupported",
  "execution.checkpoint.create": "unsupported",
  "execution.checkpoint.show": "unsupported",
  "execution.command.run": "unsupported",
  "execution.file.read": "unsupported",
  "execution.placement.create": "unsupported",
  "execution.placement.show": "unsupported",
  "execution.relocation.apply": "human-only",
  "execution.relocation.plan": "unsupported",
  "execution.relocation.reconcile": "unsupported",
  "execution.relocation.show": "unsupported",
  "execution.worktree.create": "unsupported",
  "execution.worktree.import": "unsupported",
  "execution.worktree.reconcile": "unsupported",
  "execution.worktree.remove.apply": "human-only",
  "execution.worktree.remove.plan": "unsupported",
  "execution.worktree.status": "unsupported",
  "harness.installed.list": "unsupported",
  "integration.apply.codex": "human-only",
  "integration.apply.pi-rpc": "human-only",
  "integration.plan.codex": "unsupported",
  "integration.plan.pi-rpc": "unsupported",
  "integration.remove.codex": "human-only",
  "integration.remove.pi-rpc": "human-only",
  "integration.status.codex": "unsupported",
  "integration.status.pi-rpc": "unsupported",
  "interaction.cancel": "human-only",
  "interaction.create": "human-only",
  "interaction.list": "human-only",
  "interaction.respond": "human-only",
  "interaction.show": "human-only",
  "monitor.bootstrap.create": "unsupported",
  "node.shutdown": "human-only",
  "node.status": "eligible",
  "presentation.catalog.show": "human-only",
  "presentation.project-list.show": "human-only",
  "presentation.session-list.show": "human-only",
  "presentation.workspace-directory.show": "human-only",
  "project.context.list": "unsupported",
  "project.context.record": "unsupported",
  "project.context.show": "unsupported",
  "project.create.confirm": "human-only",
  "project.create.preview": "human-only",
  "project.list": "unsupported",
  "project.register": "unsupported",
  "project.rename.confirm": "human-only",
  "project.rename.preview": "human-only",
  "project.show": "unsupported",
  "provider.pool.list": "unsupported",
  "receipt.get": "unsupported",
  "receipt.list": "unsupported",
  "run.create": "unsupported",
  "run.dispatch.settle-terminal": "unsupported",
  "run.dispatch.show": "unsupported",
  "run.inbox.ack": "unsupported",
  "run.inbox.check": "unsupported",
  "run.list": "unsupported",
  "run.question.cancel": "unsupported",
  "run.question.open": "unsupported",
  "run.question.reply": "unsupported",
  "run.show": "unsupported",
  "run.task.list": "unsupported",
  "run.task.show": "unsupported",
  "runtime.probe": "unsupported",
  "session.agent-permission.confirm": "human-only",
  "session.agent-permission.preview": "human-only",
  "session.create": "unsupported",
  "session.events.list": "unsupported",
  "session.inbox.ack": "unsupported",
  "session.inbox.check": "unsupported",
  "session.list": "eligible",
  "session.message.send": "unsupported",
  "session.observe": "unsupported",
  "session.show": "eligible",
  "session.spawn": "unsupported",
  "session.start": "unsupported",
  "terminal.controller.acquire": "unsupported",
  "terminal.controller.release": "unsupported",
  "terminal.controller.renew": "unsupported",
  "terminal.controller.request": "unsupported",
  "terminal.controller.request.show": "unsupported",
  "terminal.create": "unsupported",
  "terminal.events.list": "unsupported",
  "terminal.input.write": "unsupported",
  "terminal.list": "unsupported",
  "terminal.mutation.reconcile": "unsupported",
  "terminal.observer.attach": "unsupported",
  "terminal.observer.check": "unsupported",
  "terminal.observer.detach": "unsupported",
  "terminal.observer.resync": "unsupported",
  "terminal.read": "unsupported",
  "terminal.session.close": "unsupported",
  "terminal.session.delete": "unsupported",
  "terminal.session.resize": "unsupported",
  "terminal.session.restart": "unsupported",
  "terminal.session.signal": "unsupported",
  "terminal.show": "unsupported",
  "turn.interrupt": "unsupported",
  "turn.send": "human-only",
  "turn.show": "eligible",
  "voice.managed-turn.confirm": "human-only",
  "voice.managed-turn.preview": "eligible",
  "voice.orchestrator.context.show": "unsupported",
  "voice.orchestrator.tool.call": "unsupported",
  "voice.pi.relay": "human-only",
  "voice.pi.relay.preview": "unsupported",
  "voice.pi.relay.reconcile": "unsupported",
  "workspace.context.show": "unsupported",
  "workspace.execution.configure": "unsupported",
  "workspace.execution.show": "unsupported",
  "workspace.list": "unsupported",
  "workspace.membership.attach": "unsupported",
  "workspace.repository.attach": "unsupported",
  "workspace.select": "unsupported",
  "workspace.show": "unsupported",
} as const satisfies Record<
  LocalNodeRequestMethod,
  "eligible" | "human-only" | "unsupported"
>);

/* eslint-enable @typescript-eslint/naming-convention */

/** Shared metadata projection for any definition authoring surface. */
export const AGENT_REQUEST_OPERATION_IDS = /* @__PURE__ */ (() =>
  Object.freeze(
    LOCAL_NODE_REQUEST_METHODS.filter(
      (method) => LOCAL_NODE_METHOD_EXPOSURE[method] === "eligible",
    ),
  ))();

export const LOCAL_NODE_CONTROL_REQUEST_METHODS = [
  "node.shutdown",
  "node.status",
] as const satisfies readonly LocalNodeRequestMethod[];

export const NODE_API_HTTP_OPERATION_IDS = LOCAL_NODE_REQUEST_METHODS;
export const NODE_API_STREAM_OPERATION_IDS = ["observe.events"] as const;

export type NodeApiStreamOperationId =
  (typeof NODE_API_STREAM_OPERATION_IDS)[number];
export type NodeApiOperationId =
  LocalNodeRequestMethod | NodeApiStreamOperationId;

export type NodeApiOperationExposure =
  | {
      readonly channel: "control" | "ordinary";
      readonly httpMethod: typeof NODE_API_HTTP_METHOD;
      readonly operationId: LocalNodeRequestMethod;
      readonly path: typeof NODE_API_OPERATION_PATH;
      readonly transport: "http";
    }
  | {
      readonly operationId: NodeApiStreamOperationId;
      readonly path: typeof NODE_API_OBSERVATION_PATH;
      readonly transport: "websocket";
    };

const controlMethods = new Set<LocalNodeRequestMethod>(
  LOCAL_NODE_CONTROL_REQUEST_METHODS,
);

const httpOperationExposures = NODE_API_HTTP_OPERATION_IDS.map(
  (operationId): NodeApiOperationExposure => ({
    channel: controlMethods.has(operationId) ? "control" : "ordinary",
    httpMethod: NODE_API_HTTP_METHOD,
    operationId,
    path: NODE_API_OPERATION_PATH,
    transport: "http",
  }),
);

const streamOperationExposures = NODE_API_STREAM_OPERATION_IDS.map(
  (operationId): NodeApiOperationExposure => ({
    operationId,
    path: NODE_API_OBSERVATION_PATH,
    transport: "websocket",
  }),
);

/** Transport projection of the protocol-owned operation IDs. */
export const NODE_API_OPERATION_REGISTRY: readonly NodeApiOperationExposure[] =
  Object.freeze([...httpOperationExposures, ...streamOperationExposures]);

export const nodeApiOperationExposure = (
  operationId: NodeApiOperationId,
): NodeApiOperationExposure | undefined =>
  NODE_API_OPERATION_REGISTRY.find(
    (exposure) => exposure.operationId === operationId,
  );
