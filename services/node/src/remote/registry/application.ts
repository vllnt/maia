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

export type RemoteNodeServices = {
  /** Absent where this Node runs no remote work (tests of other scopes). */
  readonly jobs?: RemoteNodeJobs;
  readonly profile: string;
  readonly store: RemoteNodeStore;
};

/** The operator, the store and the jobs one request runs against. */
type Context = {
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

const previewRemove = Effect.fn("RemoteNode.previewRemove")(function* (
  context: Context,
  request: RemovePreviewRequest,
) {
  const { issued, node } = yield* context.store.issueRemovePreview({
    actorId: context.actorId,
    request,
  });
  return {
    ...request.parameters,
    ...issued,
    host: node.host,
    method: request.method,
    profile: node.profile,
    root: node.root,
    unitName: node.unitName,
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
        result.delivery === "new"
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
      return context.store
        .list(request.parameters.includeRemoved ?? false)
        .pipe(Effect.map((nodes) => ({ method: request.method, nodes })));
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
    const { jobs, store } = services;
    if (jobs === undefined) return yield* Effect.fail(unavailable());
    return yield* execute({ actorId: client.actorId, jobs, store }, request);
  },
);
