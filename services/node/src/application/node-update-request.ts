import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect, type FileSystem, type Layer, Option, Schema } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  readUpdateBlockers,
  type UpdateBlockerReads,
} from "../node-update/idle/index.js";
import type {
  ApplyConfirmation,
  NodeUpdateDatabaseOperations,
  RollbackConfirmation,
} from "../node-update/index.js";
import {
  applySource,
  pauseWith,
  type PolicyReading,
  readCheck,
  readOverview,
  readPolicyWith,
  readWaiting,
  requestApply,
  requestRollback,
  resumeWith,
  rollbackSource,
  setPolicyWith,
  type UpdatePolicy,
  updatePolicySchema,
  type UpdaterCheck,
  type UpdaterFiles,
  updaterFilesOf,
} from "../remote/update/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { PersistedCommandResult } from "../storage/journal/index.js";

const decodePause = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ reason: Schema.optionalKey(Schema.String) }),
  ),
);
const decodeRollback = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ from: Schema.String, node: Schema.String }),
  ),
);
const decodeApply = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      from: Schema.String,
      node: Schema.String,
      to: Schema.String,
    }),
  ),
);
const decodePolicyChange = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ value: updatePolicySchema })),
);

const receiptOf = (stored: PersistedCommandResult) => ({
  receiptId: stored.receiptId,
  replayed: stored.duplicate,
  revision: stored.aggregateRevision,
});

type UpdaterFailure = { readonly code: string; readonly message: string };

const refusalCode = (code: string) => {
  if (code === "not_installed") return "resource_not_found";
  if (code === "step_failed") return "storage_failed";
  return "storage_conflict";
};

/** The updater's failure as the Node reports it: a Node it cannot find, a file it cannot write, or a state or lock that refuses the request. */
const refusal = (error: UpdaterFailure): NodeRuntimeError =>
  makeNodeRuntimeError(refusalCode(error.code), error.message);

/** The updater files of the profile this Node serves; a machine without HOME fails with a reason. */
const updaterFiles = (profile: string) =>
  updaterFilesOf(profile).pipe(
    Effect.mapError(refusal),
    Effect.catchDefect(() =>
      Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "HOME is not set, so the updater's files cannot be found.",
        ),
      ),
    ),
  );

type OnHost = <TValue>(
  use: (
    files: UpdaterFiles,
  ) => Effect.Effect<TValue, UpdaterFailure, FileSystem.FileSystem>,
) => Effect.Effect<TValue, NodeRuntimeError>;

/** Runs an updater step on the files of this Node's profile, with the file system the Node runs on. */
const hostOn =
  (host: Layer.Layer<FileSystem.FileSystem>, profile: string): OnHost =>
  (use) =>
    updaterFiles(profile).pipe(
      Effect.flatMap((files) => use(files).pipe(Effect.mapError(refusal))),
      Effect.provide(host),
    );

const rollbackOperations = (
  database: NodeUpdateDatabaseOperations,
  onHost: OnHost,
) => ({
  confirmRollback: (actorId: string, request: RollbackConfirmation) =>
    Effect.map(
      database.recordNodeUpdateRollback(
        actorId,
        request,
        onHost((files) => requestRollback(files, request.node, request.from)),
      ),
      (stored) => ({
        ...decodeRollback(stored.resultJson),
        ...receiptOf(stored),
      }),
    ),
  previewRollback: (
    actorId: string,
    input: { readonly commandId: string; readonly node: string },
  ) =>
    onHost((files) => rollbackSource(files, input.node)).pipe(
      Effect.flatMap((from) =>
        database.previewNodeUpdateRollback(actorId, { ...input, from }),
      ),
    ),
});

/** An update asks the updater to install the release it found on one Node; the updater does it on its next run. */
const applyOperations = (
  database: NodeUpdateDatabaseOperations,
  onHost: OnHost,
) => ({
  confirmApply: (actorId: string, request: ApplyConfirmation) =>
    Effect.map(
      database.recordNodeUpdateApply(
        actorId,
        request,
        onHost((files) => requestApply(files, request.node, request)),
      ),
      (stored) => ({
        ...decodeApply(stored.resultJson),
        ...receiptOf(stored),
      }),
    ),
  previewApply: (
    actorId: string,
    input: { readonly commandId: string; readonly node: string },
  ) =>
    onHost((files) => applySource(files, input.node)).pipe(
      Effect.flatMap((versions) =>
        database.previewNodeUpdateApply(actorId, { ...input, ...versions }),
      ),
    ),
});

const pauseOf =
  (database: NodeUpdateDatabaseOperations, onHost: OnHost) =>
  (
    actorId: string,
    input: { readonly commandId: string; readonly reason?: string },
  ) =>
    Effect.map(
      database.recordNodeUpdatePause(
        actorId,
        {
          commandId: input.commandId,
          method: "node.update.pause",
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        },
        onHost((files) => pauseWith(files, input.reason ?? "")),
      ),
      (stored) => ({
        ...decodePause(stored.resultJson),
        paused: true as const,
        ...receiptOf(stored),
      }),
    );

const resumeOf =
  (database: NodeUpdateDatabaseOperations, onHost: OnHost) =>
  (actorId: string, input: { readonly commandId: string }) =>
    Effect.map(
      database.recordNodeUpdatePause(
        actorId,
        { commandId: input.commandId, method: "node.update.resume" },
        onHost(resumeWith),
      ),
      (stored) => ({ paused: false as const, ...receiptOf(stored) }),
    );

/** The policy word as clients read it, with the revision of its stream; a file the machine cannot read shows as `manual` and `unreadable`. */
const policyView = (
  revision: string,
  { policy, unreadable }: PolicyReading,
) => ({
  revision,
  ...(unreadable === undefined ? {} : { unreadable }),
  value: policy,
});

/** The JSON null a result carries for a value it does not have yet. */
const nil = Option.getOrNull(Option.none());

const orNil = <TValue>(value: TValue | undefined) =>
  Option.getOrNull(Option.fromUndefinedOr(value));

/** The pause as `check` reports it: null when updates run, else an object that holds the reason when there is one. */
const pausedView = ({ paused, reason }: UpdaterCheck) => {
  if (!paused) return nil;
  return reason === undefined ? {} : { reason };
};

const policyReadOf = (database: NodeUpdateDatabaseOperations, onHost: OnHost) =>
  Effect.zipWith(
    database.readNodeUpdatePolicyRevision,
    onHost(readPolicyWith),
    policyView,
  );

const policySetOf =
  (database: NodeUpdateDatabaseOperations, onHost: OnHost) =>
  (
    actorId: string,
    input: {
      readonly commandId: string;
      readonly revision: string;
      readonly value: UpdatePolicy;
    },
  ) =>
    Effect.map(
      database.recordNodeUpdatePolicy(
        actorId,
        input,
        onHost((files) => setPolicyWith(files, input.value)),
      ),
      (stored) => ({
        ...decodePolicyChange(stored.resultJson),
        ...receiptOf(stored),
      }),
    );

/** What the updater's last run found, with what a client needs to judge it: the version running, the policy and the pause. `web` is what the updater remembers about the web app of this machine, null when it remembers nothing. */
const checkOf = (
  database: NodeUpdateDatabaseOperations,
  onHost: OnHost,
  identity: { readonly current: string; readonly profile: string },
) =>
  Effect.zipWith(
    Effect.all([
      database.readNodeUpdateRevision,
      database.readNodeUpdatePolicyRevision,
    ]),
    onHost((files) => readCheck(files, identity.profile)),
    ([revision, policyRevision], seen: UpdaterCheck) => ({
      available: orNil(seen.available?.version),
      channel: seen.channel,
      checkedAt: orNil(seen.available?.checkedAt),
      current: identity.current,
      node: orNil(seen.node),
      paused: pausedView(seen),
      policy: policyView(policyRevision, seen.policy),
      requested: orNil(seen.requested),
      revision,
      web:
        seen.web === undefined
          ? nil
          : {
              failure: orNil(seen.web.failure),
              live: orNil(seen.web.live),
            },
    }),
  );

/** The update store beside the two Session reads the status takes from the Node's own stores. */
type NodeUpdateStores = NodeUpdateDatabaseOperations &
  UpdateBlockerReads<NodeRuntimeError>;

/**
 * Whether an update can restart this Node now (D-410): the Sessions that block
 * it, read from the Node's own stores with the rule the updater's drain
 * applies, beside the release the updater deferred for this Node as busy. The
 * updater records neither its settings nor how the last update ended yet, so
 * both are null.
 */
const statusOf = (
  database: NodeUpdateStores,
  onHost: OnHost,
  profile: string,
) =>
  Effect.all([
    readUpdateBlockers(database),
    onHost((files) => readWaiting(files, profile)),
  ]).pipe(
    Effect.map(([blockers, waiting]) => ({
      ...blockers,
      idle: blockers.blockingTotal === 0,
      last: nil,
      settings: nil,
      waiting: orNil(waiting),
    })),
  );

/**
 * The updater of this Node's profile on its machine: its pause flag, policy
 * and state live in the profile's updater folder, the same files `maia-node
 * remote pause --profile` and the profile's timer use, so a request here and a
 * command in a shell act on one updater.
 * `current` is the version this Node runs and `profile` the one it serves.
 */
export const makeNodeUpdate = (
  database: NodeUpdateStores,
  identity: { readonly current: string; readonly profile: string },
  host: Layer.Layer<FileSystem.FileSystem> = NodeFileSystem.layer,
) => {
  const onHost = hostOn(host, identity.profile);
  return {
    ...applyOperations(database, onHost),
    ...rollbackOperations(database, onHost),
    check: checkOf(database, onHost, identity),
    pause: pauseOf(database, onHost),
    policy: policyReadOf(database, onHost),
    resume: resumeOf(database, onHost),
    setPolicy: policySetOf(database, onHost),
    show: Effect.zipWith(
      database.readNodeUpdateRevision,
      onHost(readOverview),
      (revision, overview) => ({ ...overview, revision }),
    ),
    status: statusOf(database, onHost, identity.profile),
  };
};

type NodeUpdateService = ReturnType<typeof makeNodeUpdate>;

export type NodeUpdateRequestServices = {
  readonly database: NodeUpdateStores;
  /** The files the updater reads and writes; the Node's own home unless a test supplies one. */
  readonly host?: Layer.Layer<FileSystem.FileSystem>;
  /** The version this Node runs, which `node.update.check` reports as current. */
  readonly maiaVersion: string;
  readonly profile: string;
};

type NodeUpdateRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `node.update.${string}` }
>;
type NodeUpdateResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `node.update.${string}` }
>;

const tagged =
  <TMethod extends string>(method: TMethod) =>
  <TResult extends object>(effect: Effect.Effect<TResult, NodeRuntimeError>) =>
    Effect.map(effect, (result) => ({ ...result, method }));

type NodeUpdateChange = Extract<
  NodeUpdateRequest,
  {
    readonly method:
      `node.update.apply.${string}` | `node.update.rollback.${string}`;
  }
>;

/** The two-phase changes: a rollback and an install, each a preview then a confirmation. */
const runChange = (
  update: NodeUpdateService,
  actorId: string,
  request: NodeUpdateChange,
): Effect.Effect<NodeUpdateResult, NodeRuntimeError> => {
  switch (request.method) {
    case "node.update.rollback.preview":
      return tagged(request.method)(
        update.previewRollback(actorId, request.parameters),
      );
    case "node.update.rollback.confirm":
      return tagged(request.method)(
        update.confirmRollback(actorId, request.parameters),
      );
    case "node.update.apply.preview":
      return tagged(request.method)(
        update.previewApply(actorId, request.parameters),
      );
    case "node.update.apply.confirm":
      return tagged(request.method)(
        update.confirmApply(actorId, request.parameters),
      );
  }
};

const run = (
  update: NodeUpdateService,
  actorId: string,
  request: NodeUpdateRequest,
): Effect.Effect<NodeUpdateResult, NodeRuntimeError> => {
  switch (request.method) {
    case "node.update.show":
      return tagged(request.method)(update.show);
    case "node.update.check":
      return tagged(request.method)(update.check);
    case "node.update.status":
      return tagged(request.method)(update.status);
    case "node.update.policy.get":
      return tagged(request.method)(update.policy);
    case "node.update.policy.set":
      return tagged(request.method)(
        update.setPolicy(actorId, request.parameters),
      );
    case "node.update.pause":
      return tagged(request.method)(update.pause(actorId, request.parameters));
    case "node.update.resume":
      return tagged(request.method)(update.resume(actorId, request.parameters));
    case "node.update.rollback.preview":
    case "node.update.rollback.confirm":
    case "node.update.apply.preview":
    case "node.update.apply.confirm":
      return runChange(update, actorId, request);
  }
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Update controls require an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person or the coordinator the operator runs. Every update operation, a read
 * as much as a change, needs that operator; an attached principal never
 * upgrades.
 */
export const executeNodeUpdateRequest = Effect.fn("NodeUpdate.executeRequest")(
  function* (
    services: NodeUpdateRequestServices,
    request: NodeUpdateRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<NodeUpdateResult, NodeRuntimeError> {
    const { database, host, maiaVersion, profile } = services;
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    return yield* run(
      makeNodeUpdate(database, { current: maiaVersion, profile }, host),
      client.actorId,
      request,
    );
  },
);
