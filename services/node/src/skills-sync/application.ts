import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
  SkillsSyncPreviewParameters,
} from "@maiaos/protocol";
import { Effect, type FileSystem, Semaphore } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { SkillsSyncDatabaseOperations } from "./database-operations.js";
import {
  type MaiaSkillFolders,
  type MaiaSkillReads,
  readMaiaSkills,
} from "./maia-skills.js";
import {
  applySet,
  readBlobs,
  readLocalSkills,
  type SkillsFolders,
} from "./session-skills/index.js";
import {
  type ApplySet,
  digestsOf,
  pinHolds,
  pinOf,
  planOf,
  showSkills,
  type VerifiedSet,
  verifySet,
} from "./session-skills/index.js";
import { readSessionSkills } from "./session-skills/index.js";
import type {
  SkillsSyncConfirmation,
  SkillsSyncState,
  StoredPin,
} from "./store.js";

type Change = SkillsSyncPreviewParameters["change"];

export type SkillsSyncInput = {
  readonly database: SkillsSyncDatabaseOperations;
  readonly fileSystem: FileSystem.FileSystem;
  /** Where each harness reads its user skills; without it, `show` names no Maia skill. */
  readonly maiaSkillFolders?: MaiaSkillFolders;
  /** Holds one folder per Workspace: `<root>/<workspace>/skills/<name>/...`. */
  readonly root: string;
};

const noEarlierSet = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "This Workspace has no earlier skills set to restore.",
  );

const verifiedApply = (set: ApplySet) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "configuration_invalid",
        "The skills set does not match its digests.",
      ),
    try: () => verifySet(set),
  });

const restoredSet = (
  folders: SkillsFolders,
  previous: StoredPin | undefined,
): Effect.Effect<VerifiedSet, NodeRuntimeError> => {
  if (previous === undefined) return Effect.fail(noEarlierSet());
  const { pin } = previous;
  if (!pinHolds(pin))
    return Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The earlier skills pin no longer matches its digests.",
      ),
    );
  return Effect.map(readBlobs(folders, pin.skills), (skills): VerifiedSet => ({
    digest: pin.digest,
    skills,
    source: pin.source,
  }));
};

/**
 * The set a change would pin, with every digest checked: the Node recomputes
 * an applied set from its content and a restored set from the files it kept.
 * A set or pin that does not match its digests fails before any write.
 */
const incomingOf = (
  folders: SkillsFolders,
  previous: StoredPin | undefined,
  change: Change,
): Effect.Effect<VerifiedSet, NodeRuntimeError> =>
  change.kind === "apply"
    ? verifiedApply(change.set)
    : restoredSet(folders, previous);

const foldersOf = (
  input: SkillsSyncInput,
  workspace: string,
): SkillsFolders => ({
  fileSystem: input.fileSystem,
  root: input.root,
  workspace,
});

/** A recorded pin that no longer matches its own digests reads as tampered and the Node never builds on it: against it every local skill reads as added. */
const readState = (input: SkillsSyncInput, workspace: string) =>
  Effect.gen(function* () {
    const state = yield* input.database.readSkillsSyncState(workspace);
    const local = yield* readLocalSkills(foldersOf(input, workspace));
    const tampered =
      state.current !== undefined && !pinHolds(state.current.pin);
    const pinned =
      state.current === undefined || tampered
        ? new Map<string, string>()
        : digestsOf(state.current.pin.skills);
    return { local, pinned, state, tampered };
  });

const analyse = (input: SkillsSyncInput, workspace: string, change: Change) =>
  Effect.gen(function* () {
    const reading = yield* readState(input, workspace);
    const set = yield* incomingOf(
      foldersOf(input, workspace),
      reading.state.previous,
      change,
    );
    const plan = planOf({
      incoming: digestsOf(set.skills),
      local: reading.local,
      pinned: reading.pinned,
    });
    return { ...reading, plan, set };
  });

type Analysis = Effect.Success<ReturnType<typeof analyse>>;

/** Refuses the confirmation when the pin moved since the preview or a local edit conflicts with the set. */
const requireClean = (analysis: Analysis, request: SkillsSyncConfirmation) => {
  if (analysis.state.revision !== request.revision)
    return Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The skills pin changed since the preview.",
      ),
    );
  if (analysis.plan.conflicts.length > 0)
    return Effect.fail(
      makeNodeRuntimeError(
        "configuration_conflict",
        "Local skill edits conflict with the set; none is overwritten.",
      ),
    );
  return Effect.void;
};

const storedOf = (kind: Change["kind"], analysis: Analysis): StoredPin => ({
  kind,
  pin: pinOf(analysis.set),
  ...(analysis.state.current === undefined
    ? {}
    : { previousDigest: analysis.state.current.pin.digest }),
});

/** Precondition: the person confirmed the preview. The Node applies the set, then records its pin in the receipt, so the next apply finishes a cut one. */
const confirmChange = (
  input: SkillsSyncInput,
  actorId: string,
  request: SkillsSyncConfirmation,
) =>
  Effect.gen(function* () {
    const replayed = yield* input.database.admitSkillsSyncConfirmation(
      actorId,
      request,
    );
    if (replayed !== undefined) return replayed;
    const analysis = yield* analyse(input, request.workspace, request.change);
    yield* requireClean(analysis, request);
    yield* applySet(foldersOf(input, request.workspace), {
      changes: analysis.plan.changes,
      set: analysis.set,
    });
    return yield* input.database.recordSkillsSyncPin(
      actorId,
      request,
      storedOf(request.change.kind, analysis),
    );
  });

/** Writes nothing: reports what the change would do and mints the proof the confirmation repeats. */
const previewChange = (
  input: SkillsSyncInput,
  actorId: string,
  { change, commandId, workspace }: SkillsSyncPreviewParameters,
) =>
  Effect.gen(function* () {
    const analysis = yield* analyse(input, workspace, change);
    const confirmation = yield* input.database.mintSkillsSyncConfirmation(
      actorId,
      { change, commandId, revision: analysis.state.revision, workspace },
    );
    return {
      ...confirmation,
      digest: analysis.set.digest,
      kind: change.kind,
      plan: analysis.plan,
    };
  });

const standingOf = (
  state: SkillsSyncState,
  tampered: boolean,
  skills: ReturnType<typeof showSkills>,
) => {
  if (state.current === undefined) return "unpinned" as const;
  return tampered || skills.some(({ state: own }) => own !== "in_sync")
    ? ("drift" as const)
    : ("in_sync" as const);
};

const pinShown = (state: SkillsSyncState) =>
  state.current === undefined
    ? {}
    : {
        pin: {
          ...state.current.pin,
          ...(state.previous === undefined
            ? {}
            : { previousDigest: state.previous.pin.digest }),
        },
      };

/** The pin, how each skill stands against it, and each harness's copy of Maia's own skills. */
const showWorkspace = (
  input: SkillsSyncInput,
  workspace: string,
  reads: MaiaSkillReads,
) =>
  Effect.gen(function* () {
    const { local, pinned, state, tampered } = yield* readState(
      input,
      workspace,
    );
    const skills = showSkills(pinned, local);
    return {
      ...(input.maiaSkillFolders === undefined
        ? {}
        : {
            maiaSkills: yield* readMaiaSkills(
              input.fileSystem,
              input.maiaSkillFolders,
              reads,
            ),
          }),
      ...pinShown(state),
      revision: state.revision,
      skills,
      state: standingOf(state, tampered, skills),
      tampered,
      workspace,
    };
  });

/**
 * Makes the skills sync operations of one Node. A Node reads and writes the
 * skills of its own folders and its own journal alone, and one gate serializes
 * every Workspace, so a read never sees a half-applied set.
 */
export const makeSkillsSync = Effect.fn("SkillsSync.make")(function* (
  input: SkillsSyncInput,
) {
  const gate = yield* Semaphore.make(1);
  const maiaSkillReads = yield* Semaphore.make(1);
  return {
    confirm: (actorId: string, request: SkillsSyncConfirmation) =>
      gate.withPermit(confirmChange(input, actorId, request)),
    preview: (actorId: string, parameters: SkillsSyncPreviewParameters) =>
      gate.withPermit(previewChange(input, actorId, parameters)),
    /** The synced Skills a Session launching now gets, read between applies. */
    sessionSkills: gate.withPermit(
      readSessionSkills(input.fileSystem, input.root),
    ),
    show: (workspace: string) =>
      gate.withPermit(showWorkspace(input, workspace, maiaSkillReads)),
  };
});

export type SkillsSyncService = Effect.Success<
  ReturnType<typeof makeSkillsSync>
>;

export type SkillsSyncRequestServices = {
  readonly profile: string;
  /** Absent where the Node composes no skills sync. */
  readonly skillsSync?: SkillsSyncService;
};

type SkillsSyncRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `skills.sync.${string}` }
>;
type SkillsSyncResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `skills.sync.${string}` }
>;

const run = (
  service: SkillsSyncService,
  actorId: string,
  request: SkillsSyncRequest,
): Effect.Effect<SkillsSyncResult, NodeRuntimeError> => {
  switch (request.method) {
    case "skills.sync.show":
      return Effect.map(
        service.show(request.parameters.workspace),
        (shown) => ({ ...shown, method: request.method }),
      );
    case "skills.sync.preview":
      return Effect.map(
        service.preview(actorId, request.parameters),
        (preview) => ({ ...preview, method: request.method }),
      );
    case "skills.sync.confirm":
      return Effect.map(
        service.confirm(actorId, request.parameters),
        (receipt) => ({ ...receipt, method: request.method }),
      );
  }
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Skills sync requires an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Every skills sync operation, a read as much as a change, needs that
 * operator; an attached principal is never upgraded.
 */
export const executeSkillsSyncRequest = Effect.fn("SkillsSync.executeRequest")(
  function* (
    services: SkillsSyncRequestServices,
    request: SkillsSyncRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<SkillsSyncResult, NodeRuntimeError> {
    const { profile, skillsSync } = services;
    if (skillsSync === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node does not sync skills.",
        ),
      );
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    return yield* run(skillsSync, client.actorId, request);
  },
);
