import {
  ALREADY_ADOPTED_ERROR_CODE,
  type SessionAdoptPreviewOutcome,
  type SessionAdoptPreviewParameters,
  type SessionAdoptPreviewResult,
  sessionAdoptPreviewResultSchema,
} from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";

import { VENDOR_FACTS } from "../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type DiscoveryServices,
  type NativeExecutor,
  type NativeSession,
  readNativeSession,
  refused,
  requireEnded,
} from "../sessions/index.js";
import { locateSession } from "../sources/index.js";
import { nativeKey } from "../storage/index.js";

import {
  admitHostAdoption,
  type HostAdoption,
  hostAdoptionOf,
} from "./host.js";
import {
  type ManagerAdoption,
  managerAdoptionOf,
  sameManagerAdoption,
  storedManagerRequest,
  withDefaultManagerTitle,
} from "./manager.js";
import {
  inputDigest,
  iso,
  issuePreview,
  replayStoredPreview,
  requireCommandBinding,
  storePreview,
} from "./stored-preview.js";

/** What a confirmation commits, independent of the liveness it observed. */
type Binding = HostAdoption &
  ManagerAdoption &
  Pick<
    SessionAdoptPreviewResult,
    | "actorId"
    | "attestEnded"
    | "commandId"
    | "connectionId"
    | "executor"
    | "nativeId"
    | "projectId"
    | "workingDirectory"
    | "workingDirectoryOrigin"
    | "workspaceId"
  >;

const requireConnection = Effect.fn("Discovery.requireAdoptionConnection")(
  function* (services: DiscoveryServices, executor: NativeExecutor) {
    const connection =
      yield* services.database.readSystemDefaultConnection(executor);
    if (connection === undefined)
      return yield* Effect.fail(
        refused(
          `Adoption needs a system-default ${executor} Connection, the account the session already uses. Create it: maia connection create --name ${VENDOR_FACTS[executor].command} --executor ${executor} --root system-default`,
        ),
      );
    if (!connection.enabled)
      return yield* Effect.fail(
        refused(
          `The system-default ${executor} Connection ${connection.connectionId} is disabled; enable it first.`,
        ),
      );
    return connection.connectionId;
  },
);

type Claim = { readonly executor: NativeExecutor; readonly nativeId: string };

/** The Maia Session that adopted this native session, if one did. */
const adoptedBy = Effect.fn("Discovery.adoptedBy")(function* (
  services: DiscoveryServices,
  claim: Claim,
) {
  const knowledge = yield* services.database.readDiscoveryKnowledge;
  return knowledge.adoptions.get(nativeKey(claim.executor, claim.nativeId));
});

/**
 * No earlier adoption and no Maia-run Session holds this native session. An
 * earlier adoption fails with the typed code a competing confirmation gets.
 */
export const requireUnclaimed = Effect.fn("Discovery.requireUnclaimed")(
  function* (services: DiscoveryServices, claim: Claim) {
    const adopted = yield* adoptedBy(services, claim);
    if (adopted !== undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          ALREADY_ADOPTED_ERROR_CODE,
          `Maia Session ${adopted} already adopted this session.`,
        ),
      );
    const knowledge = yield* services.database.readDiscoveryKnowledge;
    if (knowledge.maiaNativeKeys.has(nativeKey(claim.executor, claim.nativeId)))
      return yield* Effect.fail(refused("Maia already runs this session."));
  },
);

const requireTarget = Effect.fn("Discovery.requireAdoptionTarget")(function* (
  services: DiscoveryServices,
  workspaceId: string,
) {
  const target = yield* services.database.readAdoptionTarget(workspaceId);
  if (target === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        "The Workspace was not found or has no ready primary checkout.",
      ),
    );
  return target;
});

/**
 * The adopted Session runs in the Workspace's primary checkout, the one
 * directory whose identity Maia revalidates before every launch. Claude
 * Code resumes a session from its own directory and nowhere else.
 */
const placement = Effect.fn("Discovery.adoptionPlacement")(function* (
  services: DiscoveryServices,
  parameters: SessionAdoptPreviewParameters,
  cwd: string,
) {
  const target = yield* requireTarget(services, parameters.workspaceId);
  const location = yield* locateSession(services.fileSystem, cwd);
  if (location.repository?.gitCommonDirectory !== target.gitCommonDirectory)
    return yield* Effect.fail(
      refused(
        location.orphaned
          ? "The session's directory no longer exists."
          : "The session ran in another repository than this Workspace; pick a Workspace of that repository.",
      ),
    );
  const origin =
    location.directory === target.checkoutPath ? "original" : "relocated";
  if (origin === "relocated" && parameters.executor === EXECUTOR_IDS.claudeCode)
    return yield* Effect.fail(
      refused(
        `Claude Code resumes a session from its own directory, and this one ran outside the Workspace checkout ${target.checkoutPath}.`,
      ),
    );
  return { origin, target } as const;
});

const requireNative = (
  native: NativeSession | undefined,
): Effect.Effect<NativeSession, NodeRuntimeError> =>
  native === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          "No such user session: it is missing, a worker or sidechain, or Maia's own.",
        ),
      )
    : Effect.succeed(native);

const bindingOf = Effect.fn("Discovery.adoptionBinding")(function* (
  services: DiscoveryServices,
  input: {
    readonly actorId: string;
    readonly native: NativeSession;
    readonly parameters: SessionAdoptPreviewParameters;
  },
) {
  const { actorId, native, parameters } = input;
  const connectionId = yield* requireConnection(services, parameters.executor);
  const { origin, target } = yield* placement(services, parameters, native.cwd);
  return {
    actorId,
    attestEnded: parameters.attestEnded === true,
    commandId: parameters.commandId,
    connectionId,
    executor: parameters.executor,
    ...hostAdoptionOf(parameters),
    ...managerAdoptionOf(
      withDefaultManagerTitle(parameters, target.managerTitle),
    ),
    nativeId: parameters.nativeId,
    projectId: target.projectId,
    workingDirectory: target.checkoutPath,
    workingDirectoryOrigin: origin,
    workspaceId: target.workspaceId,
  } satisfies Binding;
});

/** The request a stored preview answers; a replay needs every field equal. */
const sameRequest =
  (parameters: SessionAdoptPreviewParameters) =>
  (stored: SessionAdoptPreviewResult, requestIdentity: unknown): boolean =>
    stored.attestEnded === (parameters.attestEnded === true) &&
    stored.executor === parameters.executor &&
    stored.hostAuthority === parameters.hostAuthority &&
    stored.permission === parameters.permission &&
    sameManagerAdoption(
      storedManagerRequest(requestIdentity, stored),
      parameters,
    ) &&
    stored.nativeId === parameters.nativeId &&
    stored.workspaceId === parameters.workspaceId;

type PreviewRequest = {
  readonly actorId: string;
  readonly issued: Effect.Success<ReturnType<typeof issuePreview>>;
  readonly parameters: SessionAdoptPreviewParameters;
};

const replayRequest = ({ actorId, issued, parameters }: PreviewRequest) => ({
  actorId,
  commandId: parameters.commandId,
  issued,
  kind: "adopt" as const,
  matches: sameRequest(parameters),
  parse: (value: unknown) => sessionAdoptPreviewResultSchema.parse(value),
});

const alreadyAdopted = (
  { executor, nativeId }: SessionAdoptPreviewParameters,
  sessionId: string,
) =>
  ({
    alreadyAdopted: { sessionId },
    executor,
    method: "session.adopt.preview" as const,
    nativeId,
  }) satisfies SessionAdoptPreviewOutcome;

const freshPreview = Effect.fn("Discovery.freshAdoptionPreview")(function* (
  services: DiscoveryServices,
  { actorId, issued, parameters }: PreviewRequest,
) {
  yield* requireUnclaimed(services, parameters);
  const native = yield* requireNative(
    yield* readNativeSession(services, { ...parameters, now: issued.now }),
  );
  yield* requireEnded(native, parameters.attestEnded === true);
  const binding = yield* bindingOf(services, { actorId, native, parameters });
  const preview = sessionAdoptPreviewResultSchema.parse({
    ...binding,
    expiresAt: issued.expiresAt,
    inputDigest: inputDigest({ ...binding, method: "session.adopt.confirm" }),
    issuedAt: issued.issuedAt,
    lastActivityAt: iso(native.lastActivity),
    liveness: native.liveness,
    livenessEvidence: native.livenessEvidence,
    method: "session.adopt.preview",
    previewId: issued.previewId,
  });
  yield* storePreview(services, {
    actorId,
    kind: "adopt",
    preview,
    requestIdentity: managerAdoptionOf(parameters),
  });
  return preview;
});

/**
 * Checks everything adoption needs and stores the exact adoption a person
 * confirms: an ended native session, a system-default account, no earlier
 * claim, and a Workspace of the same repository. The Node skips a session an
 * earlier adoption holds before host admission, once the command ID's earlier
 * preview, if any, matches the request. A retried command ID replays
 * its stored preview once the host mode passes admission again; confirmation
 * rechecks it all.
 */
export const previewAdoption = Effect.fn("Discovery.previewAdoption")(
  function* (
    services: DiscoveryServices,
    actorId: string,
    parameters: SessionAdoptPreviewParameters,
  ): Effect.fn.Return<SessionAdoptPreviewOutcome, NodeRuntimeError> {
    const request = {
      actorId,
      issued: yield* issuePreview("adopt"),
      parameters,
    };
    const adopted = yield* adoptedBy(services, parameters);
    if (adopted !== undefined) {
      yield* requireCommandBinding(services, replayRequest(request));
      return alreadyAdopted(parameters, adopted);
    }
    yield* admitHostAdoption(services, parameters);
    const replayed = yield* replayStoredPreview(
      services,
      replayRequest(request),
    );
    return replayed ?? (yield* freshPreview(services, request));
  },
);
