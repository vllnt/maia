import {
  ALREADY_ADOPTED_ERROR_CODE,
  type SessionAdoptPreviewOutcome,
  type SessionAdoptPreviewParameters,
  type SessionAdoptPreviewResult,
  sessionAdoptPreviewResultSchema,
  type SessionWriter,
} from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";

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
    | "writer"
  >;

/** The enabled system-default Connection of the executor an adoption runs on: the account the session already uses. */
export const requireConnection = Effect.fn(
  "Discovery.requireAdoptionConnection",
)(function* (
  services: {
    readonly database: Pick<
      DiscoveryServices["database"],
      "readSystemDefaultConnection"
    >;
  },
  executor: NativeExecutor,
) {
  const connection =
    yield* services.database.readSystemDefaultConnection(executor);
  if (connection === undefined)
    return yield* Effect.fail(
      refused(
        `Adoption needs a system-default ${executor} Connection, the account the session already uses. Create it: maia connection create --name ${VENDOR_FACTS[executor].command} --harness ${executor} --root system-default`,
      ),
    );
  if (!connection.enabled)
    return yield* Effect.fail(
      refused(
        `The system-default ${executor} Connection ${connection.connectionId} is disabled; enable it first.`,
      ),
    );
  return connection.connectionId;
});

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
 * A request that names no Workspace takes the one ready Workspace whose
 * primary checkout is the session's own directory; none, or more than one,
 * refuses and asks for the Workspace by name.
 */
const workspaceAt = Effect.fn("Discovery.adoptionWorkspaceAt")(function* (
  services: DiscoveryServices,
  directory: string | undefined,
) {
  if (directory === undefined)
    return yield* Effect.fail(
      refused("The session's directory no longer exists."),
    );
  const [workspaceId, other] =
    yield* services.database.readAdoptionWorkspacesAt(directory);
  if (workspaceId === undefined || other !== undefined)
    return yield* Effect.fail(
      refused(
        `Maia found ${workspaceId === undefined ? "no" : "more than one"} ready Workspace whose primary checkout is ${directory}; name the Workspace (CLI: --workspace).`,
      ),
    );
  return workspaceId;
});

/** A `cwd` the caller names has to be the directory the runtime recorded, or its real path. */
const requireRecordedCwd = (
  given: string | undefined,
  recorded: string,
  directory: string | undefined,
): Effect.Effect<void, NodeRuntimeError> =>
  given === undefined || given === recorded || given === directory
    ? Effect.void
    : Effect.fail(
        refused(
          `The runtime recorded this session in ${recorded}, not in ${given}.`,
        ),
      );

/** Whether the session ran in the Workspace checkout; Claude Code resumes from no other directory. */
const originOf = (
  executor: SessionAdoptPreviewParameters["executor"],
  place: { readonly checkoutPath: string; readonly directory?: string },
): Effect.Effect<"original" | "relocated", NodeRuntimeError> => {
  if (place.directory === place.checkoutPath) return Effect.succeed("original");
  return executor === EXECUTOR_IDS.claudeCode
    ? Effect.fail(
        refused(
          `Claude Code resumes a session from its own directory, and this one ran outside the Workspace checkout ${place.checkoutPath}.`,
        ),
      )
    : Effect.succeed("relocated");
};

/**
 * The adopted Session runs in the Workspace's primary checkout, the one
 * directory whose identity Maia revalidates before every launch. Claude
 * Code resumes a session from its own directory and nowhere else. A `cwd`
 * the caller names has to be the directory the runtime recorded.
 */
const placement = Effect.fn("Discovery.adoptionPlacement")(function* (
  services: DiscoveryServices,
  parameters: SessionAdoptPreviewParameters,
  cwd: string,
) {
  const location = yield* locateSession(services.fileSystem, cwd);
  yield* requireRecordedCwd(parameters.cwd, cwd, location.directory);
  const target = yield* requireTarget(
    services,
    parameters.workspaceId ??
      (yield* workspaceAt(services, location.directory)),
  );
  if (location.repository?.gitCommonDirectory !== target.gitCommonDirectory)
    return yield* Effect.fail(
      refused(
        location.orphaned
          ? "The session's directory no longer exists."
          : "The session ran in another repository than this Workspace; pick a Workspace of that repository.",
      ),
    );
  const origin = yield* originOf(parameters.executor, {
    checkoutPath: target.checkoutPath,
    directory: location.directory,
  });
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
    readonly writer: SessionWriter;
  },
) {
  const { actorId, native, parameters, writer } = input;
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
    writer,
  } satisfies Binding;
});

/**
 * Who would send the session's turns. Maia does once the session has ended.
 * While another driver may hold it, an attach claims it for that driver to
 * write (D-426): running, active inside the guard window, or with no evidence
 * and no attestation. Any other request refuses, as before.
 */
const writerOf = (
  native: NativeSession,
  parameters: SessionAdoptPreviewParameters,
): Effect.Effect<SessionWriter, NodeRuntimeError> => {
  const ended = requireEnded(native, parameters.attestEnded === true).pipe(
    Effect.as<SessionWriter>("maia"),
  );
  return parameters.attach === true
    ? ended.pipe(Effect.catch(() => Effect.succeed<SessionWriter>("external")))
    : ended;
};

const requestedCwd = (requestIdentity: unknown): string | undefined =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(
      Schema.Struct({ cwd: Schema.optional(Schema.String) }),
    )(requestIdentity),
  )?.cwd;

/**
 * The request a stored preview answers; a replay needs every field equal. A
 * request that names no Workspace matches the one the Node resolved, and a
 * claim another driver writes replays for an attach alone.
 */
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
    (parameters.workspaceId === undefined ||
      stored.workspaceId === parameters.workspaceId) &&
    (stored.writer !== "external" || parameters.attach === true) &&
    requestedCwd(requestIdentity) === parameters.cwd;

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

/** What a replay compares beside the stored preview: the manager fields and the `cwd` the caller named. */
const requestIdentityOf = (parameters: SessionAdoptPreviewParameters) => ({
  ...managerAdoptionOf(parameters),
  ...(parameters.cwd === undefined ? {} : { cwd: parameters.cwd }),
});

/** The preview a person confirms: the binding, its digest, its lifetime and the liveness the Node read. */
const previewOf = (
  binding: Binding,
  issued: PreviewRequest["issued"],
  native: NativeSession,
) =>
  sessionAdoptPreviewResultSchema.parse({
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

const freshPreview = Effect.fn("Discovery.freshAdoptionPreview")(function* (
  services: DiscoveryServices,
  { actorId, issued, parameters }: PreviewRequest,
) {
  yield* requireUnclaimed(services, parameters);
  const native = yield* requireNative(
    yield* readNativeSession(services, { ...parameters, now: issued.now }),
  );
  const writer = yield* writerOf(native, parameters);
  const binding = yield* bindingOf(services, {
    actorId,
    native,
    parameters,
    writer,
  });
  const preview = previewOf(binding, issued, native);
  yield* storePreview(services, {
    actorId,
    kind: "adopt",
    preview,
    requestIdentity: requestIdentityOf(parameters),
  });
  return preview;
});

/**
 * Checks everything adoption needs and stores the exact adoption a person
 * confirms: an ended native session, or for an attach one another driver
 * still holds, claimed for that driver to write; a system-default account,
 * no earlier claim, and a Workspace of the same repository. The Node skips a session an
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
