import type { Readable } from "node:stream";

import {
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
  TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_METHOD,
  TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_TTL_MILLISECONDS,
  TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
  type TeamWorkspaceBootstrapApplyParameters,
  type TeamWorkspaceBootstrapApplyResult,
  type TeamWorkspaceBootstrapPreviewParameters,
  type TeamWorkspaceBootstrapPreviewResult,
  teamWorkspaceBootstrapPreviewResultSchema,
} from "@maiaos/protocol";
import {
  DateTime,
  Effect,
  FiberHandle,
  Option,
  Ref,
  type Scope,
  Semaphore,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  makeNodeRuntimeError,
  makeSaturatedError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { OwnerAuthority, OwnerEvidence } from "./authority.js";
import {
  type BootstrapBinding,
  bootstrapDigest,
  type ConfirmationRecord,
  reserveIdentities,
  reservePreviewId,
} from "./binding.js";
import { readConfirmationRecord } from "./confirmation.js";
import type { TeamWorkspaceStore } from "./database-operations.js";
import { BOOTSTRAP_CONFIRMATION_SETTLE_MILLISECONDS } from "./policy.js";
import type { Ownership } from "./store.js";

export type TeamWorkspaceBootstrapService = {
  readonly apply: (
    parameters: TeamWorkspaceBootstrapApplyParameters,
  ) => Effect.Effect<TeamWorkspaceBootstrapApplyResult, NodeRuntimeError>;
  readonly preview: (
    parameters: TeamWorkspaceBootstrapPreviewParameters,
  ) => Effect.Effect<TeamWorkspaceBootstrapPreviewResult, NodeRuntimeError>;
};

export type TeamWorkspaceRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | typeof TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD
      | typeof TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_METHOD;
  }
>;

export type TeamWorkspaceBootstrapInput = {
  readonly authority: OwnerAuthority;
  readonly epoch: string;
  readonly openChannel?: () => Readable;
  readonly store: TeamWorkspaceStore;
};

type Pending = {
  readonly binding: BootstrapBinding;
  readonly evidence: OwnerEvidence;
  readonly expiresAt: string;
  readonly inputDigest: string;
  readonly issuedAt: string;
  readonly previewId: string;
};

type State =
  | { readonly _tag: "closed"; readonly error: NodeRuntimeError }
  | {
      readonly _tag: "open";
      readonly confirmation: Option.Option<ConfirmationRecord>;
      readonly preview: Option.Option<Pending>;
    };

type Session = {
  readonly expiry: FiberHandle.FiberHandle<unknown, never>;
  readonly input: TeamWorkspaceBootstrapInput;
  readonly reader: FiberHandle.FiberHandle<unknown, never>;
  readonly state: Ref.Ref<State>;
};

const alreadyCompleted = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "bootstrap_already_completed",
    "This Node already has an owner.",
  );

const mismatch = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("bootstrap_binding_mismatch", message);

const initialState = (ownership: Ownership, hasChannel: boolean): State => {
  if (ownership === "owned")
    return { _tag: "closed", error: alreadyCompleted() };
  if (ownership === "partial")
    return {
      _tag: "closed",
      error: makeNodeRuntimeError(
        "bootstrap_integrity_failed",
        "The Node holds partial ownership evidence and refuses to bootstrap.",
      ),
    };
  return hasChannel
    ? { _tag: "open", confirmation: Option.none(), preview: Option.none() }
    : {
        _tag: "closed",
        error: makeNodeRuntimeError(
          "bootstrap_channel_invalid",
          "This Node was not started with a bootstrap channel.",
        ),
      };
};

const closedWith =
  (error: NodeRuntimeError) =>
  (state: State): State =>
    state._tag === "open" ? { _tag: "closed", error } : state;

const confirmed =
  (confirmation: ConfirmationRecord) =>
  (state: State): State =>
    state._tag === "open"
      ? { ...state, confirmation: Option.some(confirmation) }
      : state;

const previewed =
  (preview: Pending) =>
  (state: State): State =>
    state._tag === "open" ? { ...state, preview: Option.some(preview) } : state;

const close = (session: Session, error: NodeRuntimeError) =>
  Ref.update(session.state, closedWith(error)).pipe(
    Effect.andThen(FiberHandle.clear(session.reader)),
  );

const requireOpen = (session: Session) =>
  Ref.get(session.state).pipe(
    Effect.flatMap((state) =>
      state._tag === "open" ? Effect.succeed(state) : Effect.fail(state.error),
    ),
  );

const previewResult = (pending: Pending, epoch: string) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "The bootstrap preview could not be built.",
      ),
    try: (): TeamWorkspaceBootstrapPreviewResult =>
      teamWorkspaceBootstrapPreviewResultSchema.parse({
        authoritySource: "local-os-profile-owner",
        clientId: pending.binding.clientId,
        commandId: pending.binding.commandId,
        deviceId: pending.binding.deviceId,
        expectedBootstrapRevision: "0",
        expiresAt: pending.expiresAt,
        inputDigest: pending.inputDigest,
        issuedAt: pending.issuedAt,
        method: TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_METHOD,
        nodeEpoch: epoch,
        nodeId: pending.binding.nodeId,
        previewId: pending.previewId,
        releaseQualified: false,
        role: "owner",
        schemaVersion: TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
        teamWorkspaceId: pending.binding.teamWorkspaceId,
        userId: pending.binding.userId,
      }),
  });

const buildPending = Effect.fn("TeamWorkspace.buildPending")(function* (
  input: TeamWorkspaceBootstrapInput,
  parameters: TeamWorkspaceBootstrapPreviewParameters,
  evidence: OwnerEvidence,
) {
  const issued = yield* DateTime.now;
  const binding: BootstrapBinding = {
    ...(yield* reserveIdentities),
    commandId: parameters.commandId,
    nodeEpoch: input.epoch,
    ownerDisplayName: parameters.ownerDisplayName,
    workspaceName: parameters.workspaceName,
  };
  const pending: Pending = {
    binding,
    evidence,
    expiresAt: DateTime.formatIso(
      DateTime.addDuration(
        issued,
        TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_TTL_MILLISECONDS,
      ),
    ),
    inputDigest: bootstrapDigest(binding),
    issuedAt: DateTime.formatIso(issued),
    previewId: yield* reservePreviewId,
  };
  return pending;
});

const matchesPreview = (
  pending: Pending,
  parameters: TeamWorkspaceBootstrapApplyParameters,
): boolean =>
  pending.previewId === parameters.previewId &&
  pending.binding.commandId === parameters.commandId &&
  pending.inputDigest === parameters.inputDigest &&
  bootstrapDigest({
    ...pending.binding,
    ownerDisplayName: parameters.ownerDisplayName,
    workspaceName: parameters.workspaceName,
  }) === pending.inputDigest;

const requirePreview = (
  preview: Option.Option<Pending>,
  parameters: TeamWorkspaceBootstrapApplyParameters,
): Effect.Effect<Pending, NodeRuntimeError> =>
  Option.isSome(preview) && matchesPreview(preview.value, parameters)
    ? Effect.succeed(preview.value)
    : Effect.fail(
        mismatch("The apply request does not match the pending preview."),
      );

const confirmationMatches = (
  record: ConfirmationRecord,
  pending: Pending,
  epoch: string,
): boolean =>
  record.previewId === pending.previewId &&
  record.commandId === pending.binding.commandId &&
  record.inputDigest === pending.inputDigest &&
  record.nodeEpoch === epoch;

const requireConfirmation = (
  confirmation: Option.Option<ConfirmationRecord>,
  pending: Pending,
  epoch: string,
): Effect.Effect<void, NodeRuntimeError> =>
  Option.match(confirmation, {
    onNone: () =>
      Effect.fail(
        makeNodeRuntimeError(
          "bootstrap_confirmation_required",
          "No inherited confirmation is waiting.",
        ),
      ),
    onSome: (record) =>
      confirmationMatches(record, pending, epoch)
        ? Effect.void
        : Effect.fail(
            mismatch("The inherited confirmation does not match the preview."),
          ),
  });

const expireAfterTtl = (session: Session) =>
  Effect.sleep(TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_TTL_MILLISECONDS).pipe(
    Effect.andThen(
      close(
        session,
        makeNodeRuntimeError(
          "bootstrap_preview_expired",
          "The bootstrap preview expired.",
        ),
      ),
    ),
  );

const preview = Effect.fn("TeamWorkspace.preview")(function* (
  session: Session,
  parameters: TeamWorkspaceBootstrapPreviewParameters,
) {
  yield* requireOpen(session);
  const evidence = yield* session.input.authority.capture;
  const pending = yield* buildPending(session.input, parameters, evidence);
  yield* Ref.update(session.state, previewed(pending));
  yield* FiberHandle.run(session.expiry, expireAfterTtl(session));
  return yield* previewResult(pending, session.input.epoch);
});

const priorOrFail = Effect.fn("TeamWorkspace.priorOrFail")(function* (
  session: Session,
  parameters: TeamWorkspaceBootstrapApplyParameters,
  error: NodeRuntimeError,
) {
  if (error.code !== "bootstrap_already_completed")
    return yield* Effect.fail(error);
  const prior = yield* session.input.store.replay(parameters);
  return prior ?? (yield* Effect.fail(error));
});

const awaitDelivery = (session: Session) =>
  FiberHandle.awaitEmpty(session.reader).pipe(
    Effect.timeoutOrElse({
      duration: BOOTSTRAP_CONFIRMATION_SETTLE_MILLISECONDS,
      orElse: () => Effect.void,
    }),
  );

const confirmedPending = Effect.fn("TeamWorkspace.confirmedPending")(function* (
  session: Session,
  parameters: TeamWorkspaceBootstrapApplyParameters,
) {
  const pending = yield* requirePreview(
    (yield* requireOpen(session)).preview,
    parameters,
  );
  yield* awaitDelivery(session);
  const { confirmation } = yield* requireOpen(session);
  yield* requireConfirmation(confirmation, pending, session.input.epoch);
  return pending;
});

const commitPending = Effect.fn("TeamWorkspace.commitPending")(function* (
  session: Session,
  pending: Pending,
) {
  const result = yield* session.input.store
    .commit({
      binding: pending.binding,
      expiresAt: pending.expiresAt,
      inputDigest: pending.inputDigest,
      previewId: pending.previewId,
      verifyAuthority: session.input.authority.verify(pending.evidence),
    })
    .pipe(
      Effect.tapError((error) =>
        error.code === "bootstrap_authority_unavailable" ||
        error.code === "bootstrap_preview_expired"
          ? close(session, error)
          : Effect.void,
      ),
    );
  yield* Ref.set(session.state, { _tag: "closed", error: alreadyCompleted() });
  return result;
});

const apply = Effect.fn("TeamWorkspace.apply")(function* (
  session: Session,
  parameters: TeamWorkspaceBootstrapApplyParameters,
) {
  const state = yield* Ref.get(session.state);
  if (state._tag === "closed")
    return yield* priorOrFail(session, parameters, state.error);
  return yield* commitPending(
    session,
    yield* confirmedPending(session, parameters),
  );
});

const watchChannel = (open: () => Readable, state: Ref.Ref<State>) =>
  readConfirmationRecord(open).pipe(
    Effect.matchEffect({
      onFailure: (error) => Ref.update(state, closedWith(error)),
      onSuccess: (record) => Ref.update(state, confirmed(record)),
    }),
  );

const openSession = Effect.fn("TeamWorkspace.openSession")(function* (
  input: TeamWorkspaceBootstrapInput,
): Effect.fn.Return<Session, NodeRuntimeError, Scope.Scope> {
  const { openChannel, store } = input;
  const initial = initialState(
    yield* store.ownership,
    openChannel !== undefined,
  );
  const state = yield* Ref.make(initial);
  const reader = yield* FiberHandle.make<unknown, never>();
  const expiry = yield* FiberHandle.make<unknown, never>();
  if (initial._tag === "open" && openChannel !== undefined)
    yield* FiberHandle.run(reader, watchChannel(openChannel, state));
  return { expiry, input, reader, state };
});

const refuseConcurrent =
  (lock: Semaphore.Semaphore) =>
  <TValue, TRequirements>(
    effect: Effect.Effect<TValue, NodeRuntimeError, TRequirements>,
  ): Effect.Effect<TValue, NodeRuntimeError, TRequirements> =>
    lock
      .withPermitsIfAvailable(1)(effect)
      .pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                makeSaturatedError(
                  "admission",
                  "Another bootstrap request is in progress.",
                ),
              ),
            onSome: Effect.succeed,
          }),
        ),
      );

export const makeTeamWorkspaceBootstrap = Effect.fn(
  "TeamWorkspace.makeBootstrap",
)(function* (
  input: TeamWorkspaceBootstrapInput,
): Effect.fn.Return<
  TeamWorkspaceBootstrapService,
  NodeRuntimeError,
  Scope.Scope | SecureRandom.SecureRandom
> {
  const crypto = yield* SecureRandom.SecureRandom;
  const session = yield* openSession(input);
  const exclusive = refuseConcurrent(yield* Semaphore.make(1));
  return {
    apply: (parameters) => exclusive(apply(session, parameters)),
    preview: (parameters) =>
      exclusive(preview(session, parameters)).pipe(
        Effect.provideService(SecureRandom.SecureRandom, crypto),
      ),
  };
});

export const executeTeamWorkspaceRequest = (
  service: TeamWorkspaceBootstrapService | undefined,
  request: TeamWorkspaceRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> => {
  if (service === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "bootstrap_authority_unavailable",
        "This Node does not compose the bootstrap service.",
      ),
    );
  return request.method === TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD
    ? service.apply(request.parameters)
    : service.preview(request.parameters);
};
