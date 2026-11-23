import type { RemoteNodeInstallPlan } from "@maiaos/protocol";
import { Effect, Option } from "effect";

import { showAuthenticatedClientContext } from "../../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { InstallPlan } from "../host/index.js";
import type { RemoteInstallError } from "../install/index.js";

import {
  type InstallConfirmRequest,
  type InstallInput,
  installInputDigest,
  type InstallPreviewRequest,
  type RegisterConfirmRequest,
  registerInputDigest,
  registerPlanDigest,
  type RegisterPreviewRequest,
  type RemoteNodeRequest,
  type RemoteNodeResult,
  type RemoveConfirmRequest,
  type RemovePreviewRequest,
} from "./contract.js";
import type { RemoteNodeJobs } from "./jobs.js";
import type { RemoteNodeStore } from "./store.js";
import {
  blockersSummary,
  factsSummary,
  planDigest,
  planSummary,
} from "./summary.js";
import { type UpdaterListing, withUpdateStates } from "./update-state.js";

export type RemoteNodeServices = {
  /** Absent where this Node runs no remote work (tests of other scopes). */
  readonly jobs?: RemoteNodeJobs;
  readonly profile: string;
  readonly store: RemoteNodeStore;
  /** The updater's records on this machine. Absent where this Node composes no updater, so a list carries no update state. */
  readonly updates?: Effect.Effect<
    UpdaterListing,
    { readonly message: string }
  >;
};

/** The operator, the store and the jobs one request runs against. */
type Context = Pick<RemoteNodeServices, "profile" | "updates"> & {
  readonly actorId: string;
  readonly jobs: RemoteNodeJobs;
  readonly store: RemoteNodeStore;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Remote Nodes require an authenticated operator without an Invocation attachment.",
  );

const unavailable = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "This Node does not install remote Nodes.",
  );

const nodeError = (error: RemoteInstallError): NodeRuntimeError =>
  error.code === "artifacts_invalid"
    ? makeNodeRuntimeError("configuration_invalid", error.message)
    : makeNodeRuntimeError(
        "transport_failed",
        [error.message, error.detail].filter(Boolean).join("\n"),
        true,
      );

const PREVIEW = "node.remote.install.preview" as const;

const summaryFor = (
  context: Context,
  parameters: InstallInput,
  installPlan: InstallPlan,
) =>
  Effect.map(context.store.read(parameters.name), (recorded) =>
    planSummary({
      keep: parameters.keep,
      plan: installPlan,
      ...(recorded === undefined || recorded.state === "removed"
        ? {}
        : { recorded }),
    }),
  );

const issuePreview = (
  context: Context,
  parameters: InstallInput,
  plan: { readonly digest: string; readonly summary: RemoteNodeInstallPlan },
) =>
  context.store.issueInstallPreview({
    actorId: context.actorId,
    commandId: parameters.commandId,
    host: parameters.host,
    inputDigestFor: (expectedRevision) =>
      installInputDigest({
        actorId: context.actorId,
        expectedRevision,
        parameters,
        planDigest: plan.digest,
      }),
    name: parameters.name,
    plan: plan.summary,
  });

/** Issues the confirmation of a ready plan, bound to its digest and the registry revision. */
const readyPreview = Effect.fn("RemoteNode.readyPreview")(function* (
  context: Context,
  parameters: InstallInput,
  installPlan: InstallPlan,
) {
  const summary = yield* summaryFor(context, parameters, installPlan);
  const digest = planDigest(installPlan);
  const issued = yield* issuePreview(context, parameters, { digest, summary });
  return {
    ...issued,
    commandId: parameters.commandId,
    method: PREVIEW,
    name: parameters.name,
    plan: summary,
    planDigest: digest,
    state: "ready" as const,
  };
});

const previewInstall = Effect.fn("RemoteNode.previewInstall")(function* (
  context: Context,
  request: InstallPreviewRequest,
) {
  const { parameters } = request;
  const finished = yield* context.jobs
    .preview(parameters, parameters.waitMs ?? 0)
    .pipe(Effect.mapError(nodeError));
  if (Option.isNone(finished))
    return {
      commandId: parameters.commandId,
      method: PREVIEW,
      state: "probing" as const,
    };
  const { facts, outcome } = yield* finished.value.pipe(
    Effect.mapError(nodeError),
  );
  return outcome._tag === "Blocked"
    ? {
        blockers: blockersSummary(outcome.blockers),
        commandId: parameters.commandId,
        facts: factsSummary(facts),
        method: PREVIEW,
        state: "blocked" as const,
      }
    : yield* readyPreview(context, parameters, outcome.plan);
});

/** The confirmation's receipt with the record as it stands once the wait ends. */
const afterJob = Effect.fn("RemoteNode.afterJob")(function* (
  context: Context,
  request: InstallConfirmRequest | RemoveConfirmRequest,
  confirmed: Effect.Success<ReturnType<RemoteNodeStore["confirmInstall"]>>,
) {
  const { name, waitMs } = request.parameters;
  yield* context.jobs.awaitJob(name, waitMs ?? 0);
  const node = yield* context.store.read(name);
  return { ...confirmed, method: request.method, node: node ?? confirmed.node };
});

const confirmInstall = Effect.fn("RemoteNode.confirmInstall")(function* (
  context: Context,
  request: InstallConfirmRequest,
) {
  const { parameters } = request;
  const confirmed = yield* Effect.uninterruptible(
    Effect.tap(
      context.store.confirmInstall({ actorId: context.actorId, request }),
      (result) =>
        result.delivery === "new"
          ? context.jobs.startInstall({
              commandId: parameters.commandId,
              parameters,
              planDigest: parameters.planDigest,
            })
          : Effect.void,
    ),
  );
  return yield* afterJob(context, request, confirmed);
});

/** Greets the running Node and issues the confirmation of what a register records. */
const previewRegister = Effect.fn("RemoteNode.previewRegister")(function* (
  context: Context,
  request: RegisterPreviewRequest,
) {
  const { actorId, jobs, store } = context;
  const { method, parameters } = request;
  const { commandId, name } = parameters;
  yield* store.admitRegister(parameters);
  const plan = yield* jobs.greet(parameters);
  const planDigest = registerPlanDigest(plan);
  const issued = yield* store.issueRegisterPreview({
    actorId,
    commandId,
    inputDigestFor: (expectedRevision) =>
      registerInputDigest({
        actorId,
        expectedRevision,
        parameters,
        planDigest,
      }),
    name,
    plan,
  });
  return { ...issued, commandId, method, name, plan, planDigest };
});

/** Reconciles a retry without ssh; otherwise greets the previewed launcher again and records the Node. */
const confirmRegister = Effect.fn("RemoteNode.confirmRegister")(function* (
  context: Context,
  request: RegisterConfirmRequest,
) {
  const { actorId, jobs, store } = context;
  const { method } = request;
  const admitted = yield* store.admitRegisterConfirm({ actorId, request });
  if ("replay" in admitted) return { ...admitted.replay, method };
  const { host, launcherPath } = admitted.plan;
  const observed = yield* jobs.greet({ host, launcherPath });
  const confirmed = yield* store.confirmRegister({
    actorId,
    observed,
    request,
  });
  return { ...confirmed, method };
});

const previewRemove = Effect.fn("RemoteNode.previewRemove")(function* (
  context: Context,
  request: RemovePreviewRequest,
) {
  const { issued, node } = yield* context.store.issueRemovePreview({
    actorId: context.actorId,
    request,
  });
  const { host, origin, profile, root, unitName } = node;
  return {
    ...request.parameters,
    ...issued,
    host,
    method: request.method,
    ...(origin === undefined ? {} : { origin }),
    profile,
    ...(root === undefined ? {} : { root }),
    ...(unitName === undefined ? {} : { unitName }),
  };
});

const confirmRemove = Effect.fn("RemoteNode.confirmRemove")(function* (
  context: Context,
  request: RemoveConfirmRequest,
) {
  const { parameters } = request;
  const confirmed = yield* Effect.uninterruptible(
    Effect.tap(
      context.store.confirmRemove({ actorId: context.actorId, request }),
      (result) =>
        result.delivery === "new" && result.node.state === "removing"
          ? context.jobs.startRemove({
              commandId: parameters.commandId,
              node: result.node,
              purge: parameters.purge,
            })
          : Effect.void,
    ),
  );
  return yield* afterJob(context, request, confirmed);
});

/**
 * The registered Nodes, each with what the updater on this machine says about
 * it. An updater state that fails to load gives every Node an explicit unknown
 * and never fails the list.
 */
const listNodes = Effect.fn("RemoteNode.list")(function* (
  context: Context,
  includeRemoved: boolean,
) {
  const { profile, store, updates } = context;
  const nodes = yield* store.list(includeRemoved);
  if (updates === undefined)
    return { method: "node.remote.list" as const, nodes };
  const reading = yield* updates.pipe(
    Effect.catch((error) => Effect.succeed({ unreadable: error.message })),
  );
  return {
    method: "node.remote.list" as const,
    ...withUpdateStates({ nodes, profile, reading }),
  };
});

const execute = (
  context: Context,
  request: RemoteNodeRequest,
): Effect.Effect<RemoteNodeResult, NodeRuntimeError> => {
  switch (request.method) {
    case "node.remote.install.confirm":
      return confirmInstall(context, request);
    case "node.remote.install.preview":
      return previewInstall(context, request);
    case "node.remote.list":
      return listNodes(context, request.parameters.includeRemoved ?? false);
    case "node.remote.register.confirm":
      return confirmRegister(context, request);
    case "node.remote.register.preview":
      return previewRegister(context, request);
    case "node.remote.remove.confirm":
      return confirmRemove(context, request);
    case "node.remote.remove.preview":
      return previewRemove(context, request);
  }
};

/**
 * Precondition: the Node transport authenticated the profile's operator. An
 * attached Session never reads or changes the registry; every install and
 * removal follows a preview, a confirmation bound to it and a receipt.
 */
export const executeRemoteNodeRequest = Effect.fn("RemoteNode.executeRequest")(
  function* (
    services: RemoteNodeServices,
    request: RemoteNodeRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<RemoteNodeResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    const { jobs, profile, store, updates } = services;
    if (jobs === undefined) return yield* Effect.fail(unavailable());
    return yield* execute(
      {
        actorId: client.actorId,
        jobs,
        profile,
        store,
        ...(updates === undefined ? {} : { updates }),
      },
      request,
    );
  },
);
