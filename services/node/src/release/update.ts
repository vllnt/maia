import { DateTime, Effect, Ref } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import { requireRoom } from "./disk/index.js";
import {
  installLocked,
  recoverStaging,
  requireSupportedPlatform,
  resolveHome,
  resolveRequest,
} from "./install.js";
import {
  encodeSelection,
  quoted,
  refuse,
  type ReleaseLayout,
  type Selection,
} from "./layout.js";
import { prunedAfter, type PruneReport } from "./prune.js";
import {
  canonicalPath,
  homeFacts,
  readStatus,
  type ReleaseStatus,
  withInstallLock,
} from "./store.js";
import {
  type Actor,
  listUpdates,
  newUpdateId,
  sweepUpdates,
  UPDATE_FORMAT,
  type UpdateRecord,
  writeUpdate,
} from "./update-record.js";
import {
  commit,
  locateDatabase,
  nextSelection,
  planFor,
  type PlanInput,
  requireBoundProfile,
  type UsePlan,
  withProfileLock,
} from "./use.js";

const CONFIRMATION_MINUTES = 10;
const MIB = 1024 * 1024;

/** Provisional sizes (D-140): no install ran on a measured disk yet, so they err high. Replace them with measurements. */
export const INSTALL_PEAK_BYTES = 2048 * MIB;
/** What one commit writes beside its target: a record, the launchers or the pointer. */
export const COMMIT_BYTES = MIB;
/** The free space each filesystem keeps after the update writes to it. */
export const RESERVE_BYTES = 512 * MIB;

const CHANGED =
  "The plan changed since it was previewed (a version, the selection, the profile's data or where it is, or the target's files). Preview it again. Nothing was changed.";

export type UpdateConfirmation =
  | { readonly digest: string; readonly id: string; readonly kind: "id" }
  | { readonly kind: "none" }
  | { readonly kind: "yes" };

export type UpdateInput = {
  readonly actor: Actor;
  readonly confirmation: UpdateConfirmation;
  /** The Node.js binary the launcher pins: the one running this command. */
  readonly interpreter: string;
  readonly layout: ReleaseLayout;
  /** `<os>-<arch>` of the machine. */
  readonly platform: string;
  readonly profile: string;
  /** An exact version, `nightly` or `canary`. */
  readonly request: string;
  readonly runtimeRootOverride?: string;
};

export type UpdateResult = {
  readonly applied: boolean;
  /** `<id>:<digest>`, which a preview prints. */
  readonly confirmation?: string;
  readonly expiresAt?: string;
  readonly id?: string;
  readonly plan?: UsePlan;
  readonly profile: string;
  /** The installs the update removed afterwards and why each other one stays. */
  readonly pruned?: PruneReport;
  /** True when this run finished or reported an update that an earlier run began. */
  readonly resumed: boolean;
  /** `superseded`: the update finished earlier and the selection has changed since. */
  readonly state:
    "planned" | "selected_pending_restart" | "superseded" | "unchanged";
  readonly to: string;
};

type Live = Effect.Success<ReturnType<typeof planFor>>;

const planInput = (input: UpdateInput, target: string): PlanInput => ({
  interpreter: input.interpreter,
  layout: input.layout,
  profile: input.profile,
  ...(input.runtimeRootOverride === undefined
    ? {}
    : { runtimeRootOverride: input.runtimeRootOverride }),
  target,
});

const selectionText = (selection: Selection | undefined): string =>
  selection === undefined ? "" : encodeSelection(selection);

const sameSelection = (
  left: Selection | undefined,
  right: Selection | undefined,
): boolean => selectionText(left) === selectionText(right);

const namesRecord = (request: string, record: UpdateRecord): boolean =>
  request === record.request || request === record.to;

const requireSpace = (layout: ReleaseLayout, installs: boolean) =>
  requireRoom(
    [
      {
        bytes: installs ? INSTALL_PEAK_BYTES : 0,
        path: layout.versionsDirectory,
      },
      { bytes: COMMIT_BYTES, path: layout.root },
      { bytes: COMMIT_BYTES, path: layout.binDirectory },
      { bytes: COMMIT_BYTES, path: layout.updatesDirectory },
    ].filter(({ bytes }) => bytes > 0),
    RESERVE_BYTES,
  );

const unfinished = (record: UpdateRecord) => (error: NodeRuntimeError) =>
  makeNodeRuntimeError(
    error.code,
    `${error.message} Update ${record.id} to ${record.to} is unfinished; run the same command again to finish it.`,
    error.retryable,
  );

/** The report of an update that finished earlier; it says so when the selection has moved on since. */
const receipt = (
  record: UpdateRecord,
  selection: Selection | undefined,
): UpdateResult => ({
  applied: false,
  id: record.id,
  profile: record.profile,
  resumed: true,
  state: sameSelection(selection, record.selectionAfter)
    ? "selected_pending_restart"
    : "superseded",
  to: record.to,
});

/**
 * The plan of an update, which never restores data: data newer than the
 * target reads stays refused here, and `release use` is the way back.
 */
const forwardPlan = (input: Parameters<typeof planFor>[0]) =>
  planFor(input).pipe(
    Effect.filterOrFail(
      ({ plan }) => plan.state.verdict !== "newer",
      ({ plan }) =>
        refuse(
          `Profile ${plan.profile} is newer for ${plan.to}: it is newer than the target can read, and release update does not restore data. Switch back with 'maia-node release use ${plan.to} --profile ${plan.profile}', which restores the migration backup. Nothing was changed.`,
        ),
    ),
  );

/** Where the profile keeps its database, through every link: a parent folder moved to another place is another database. */
const databasePlace = (input: UpdateInput) =>
  locateDatabase(input).pipe(Effect.flatMap(canonicalPath));

/** The live plan, the whole live selection (previous version included), the home and the database must match the record. */
const requireUnchanged = (
  input: UpdateInput,
  record: UpdateRecord,
  live: Live,
) =>
  Effect.gen(function* () {
    const database = yield* databasePlace(input);
    if (
      live.plan.digest !== record.digest ||
      !sameSelection(live.selection, record.selectionBefore) ||
      record.home !== input.layout.root ||
      record.database !== database
    ) {
      yield* writeUpdate(input.layout, { ...record, phase: "abandoned" });
      return yield* Effect.fail(refuse(CHANGED));
    }
  });

/** Records `applying` before the commit starts, so a crash leaves work that the next run finishes offline. */
const commitRecorded = (input: UpdateInput, record: UpdateRecord, live: Live) =>
  Effect.gen(function* () {
    yield* requireSpace(input.layout, false);
    if (record.phase === "planned") {
      yield* writeUpdate(input.layout, { ...record, phase: "applying" });
    }
    yield* commit(input, live.plan, live.selection).pipe(
      Effect.andThen(
        writeUpdate(input.layout, { ...record, phase: "selected" }),
      ),
      Effect.mapError(unfinished(record)),
    );
  });

const applied = (record: UpdateRecord, plan: UsePlan): UpdateResult => ({
  applied: true,
  id: record.id,
  plan,
  profile: record.profile,
  resumed: record.phase === "applying",
  state: "selected_pending_restart",
  to: record.to,
});

/** Applies a recorded plan under the profile lock, or abandons the record when the world moved. */
const apply = (input: UpdateInput, record: UpdateRecord) =>
  withProfileLock(
    input,
    Effect.gen(function* () {
      const live = yield* forwardPlan(planInput(input, record.to));
      yield* requireUnchanged(input, record, live);
      yield* commitRecorded(input, record, live);
      return applied(record, live.plan);
    }),
  );

/** True when this run asks to finish the unfinished update: same target, with `--yes` or that update's own confirmation. */
const finishes = (input: UpdateInput, pending: UpdateRecord): boolean =>
  namesRecord(input.request, pending) &&
  (input.confirmation.kind === "yes" ||
    (input.confirmation.kind === "id" &&
      input.confirmation.id === pending.id &&
      input.confirmation.digest === pending.digest));

/** Finishes the unfinished update offline when asked to, and otherwise stops: no new update starts beside it. */
const settle = (input: UpdateInput, pending: UpdateRecord) =>
  finishes(input, pending)
    ? apply(input, pending)
    : Effect.fail(
        refuse(
          `Update ${pending.id} to ${pending.to} is unfinished. Finish it with 'maia-node release update ${pending.to} --profile ${pending.profile} --yes'. Nothing was started.`,
        ),
      );

/** Checks who confirms, what for and when. */
const requireConfirmable = (input: UpdateInput, record: UpdateRecord) =>
  Effect.gen(function* () {
    if (record.actor.uid !== input.actor.uid) {
      return yield* Effect.fail(
        refuse(
          `This preview came from ${quoted(record.actor.name)}; that user must confirm it.`,
        ),
      );
    }
    if (!namesRecord(input.request, record)) {
      return yield* Effect.fail(
        refuse(
          `This confirmation is for the update of ${quoted(record.request)} (${record.to}), not ${quoted(input.request)}.`,
        ),
      );
    }
    const now = yield* DateTime.now;
    if (
      DateTime.toEpochMillis(DateTime.makeUnsafe(record.expiresAt)) <=
      DateTime.toEpochMillis(now)
    ) {
      return yield* Effect.fail(
        refuse(
          `The preview expired at ${record.expiresAt}. Preview the update again.`,
        ),
      );
    }
  });

/** What `reconciled` read under the install lock: the status and the update records. */
type Known = ReleaseStatus & { readonly records: readonly UpdateRecord[] };

/** Applies the preview that a confirmation names; a used confirmation reports its receipt. */
const confirm = (
  input: UpdateInput,
  confirmation: { readonly digest: string; readonly id: string },
  { records, selection }: Known,
) =>
  Effect.gen(function* () {
    const record = records.find(({ id }) => id === confirmation.id);
    if (
      record?.digest !== confirmation.digest ||
      record.phase === "abandoned"
    ) {
      return yield* Effect.fail(
        refuse(
          "No current preview matches that confirmation. Preview the update again.",
        ),
      );
    }
    if (record.phase === "selected") return receipt(record, selection);
    yield* requireConfirmable(input, record);
    return yield* apply(input, record);
  });

const newRecord = (input: UpdateInput, live: Live) =>
  Effect.gen(function* () {
    const expires = DateTime.add(yield* DateTime.now, {
      minutes: CONFIRMATION_MINUTES,
    });
    return {
      actor: input.actor,
      database: yield* databasePlace(input),
      digest: live.plan.digest,
      expiresAt: DateTime.formatIso(expires),
      format: UPDATE_FORMAT,
      home: input.layout.root,
      id: yield* newUpdateId,
      phase: "planned",
      profile: input.profile,
      request: input.request,
      selectionAfter: nextSelection(live.plan, live.selection),
      ...(live.selection === undefined
        ? {}
        : { selectionBefore: live.selection }),
      to: live.plan.to,
    } satisfies UpdateRecord;
  });

const outcome = (
  state: "planned" | "unchanged",
  record: undefined | UpdateRecord,
  plan: UsePlan,
): UpdateResult => ({
  applied: false,
  ...(record === undefined
    ? {}
    : {
        confirmation: `${record.id}:${record.digest}`,
        expiresAt: record.expiresAt,
        id: record.id,
      }),
  plan,
  profile: plan.profile,
  resumed: false,
  state,
  to: plan.to,
});

/** A new attempt: reclaim leftover staging, resolve, make room, install, plan and record the preview, then apply it for `--yes`. */
const begin = (input: UpdateInput, installed: readonly string[]) =>
  Effect.gen(function* () {
    yield* recoverStaging(input.layout);
    const to = yield* resolveRequest(input.request);
    yield* requireSpace(input.layout, !installed.includes(to));
    yield* installLocked(input.layout, to);
    const live = yield* forwardPlan(planInput(input, to));
    if (live.plan.unchanged) return outcome("unchanged", undefined, live.plan);
    const record = yield* newRecord(input, live);
    yield* writeUpdate(input.layout, record);
    return input.confirmation.kind === "yes"
      ? yield* apply(input, record)
      : outcome("planned", record, live.plan);
  });

/** Finishes the record of an update whose commit landed before its record said so. */
const markLanded = (
  layout: ReleaseLayout,
  records: readonly UpdateRecord[],
  pending: undefined | UpdateRecord,
) =>
  Effect.gen(function* () {
    if (pending === undefined) return { landed: pending, records };
    const landed = { ...pending, phase: "selected" } as const;
    yield* writeUpdate(layout, landed);
    return {
      landed,
      records: records.map((record) =>
        record.id === landed.id ? landed : record,
      ),
    };
  });

/**
 * Sweeps and lists the update records, then sets `listed`: until both
 * succeed, a failure, a defect or an interruption leaves it unset, and the
 * clean-up after the attempt removes nothing.
 */
const sweptAndListed = (layout: ReleaseLayout, listed: Ref.Ref<boolean>) =>
  sweepUpdates(layout).pipe(
    Effect.andThen(listUpdates(layout)),
    Effect.tap(() => Ref.set(listed, true)),
  );

/** Under the install lock, settles unfinished work before anything else resolves or installs. */
const reconciled = (input: UpdateInput, listed: Ref.Ref<boolean>) =>
  Effect.gen(function* () {
    const status = yield* readStatus(input.layout);
    const { installed, selection } = status;
    yield* requireBoundProfile(selection, input.profile);
    const found = yield* sweptAndListed(input.layout, listed);
    const pending = found.find(({ phase }) => phase === "applying");
    if (
      pending !== undefined &&
      !sameSelection(selection, pending.selectionAfter)
    ) {
      return yield* settle(input, pending);
    }
    const { landed, records } = yield* markLanded(input.layout, found, pending);
    const { confirmation, request } = input;
    if (confirmation.kind === "id") {
      return yield* confirm(input, confirmation, { ...status, records });
    }
    return landed !== undefined && namesRecord(request, landed)
      ? receipt(landed, selection)
      : yield* begin(
          input,
          installed.map(({ version }) => version),
        );
  });

/**
 * Installs the newest build of a channel (or an exact version) and selects it
 * for a stopped profile in two steps: a preview that stages the install and
 * records the plan, then a confirmation of that exact record or `--yes`. It
 * looks for unfinished work first and finishes it offline on its saved
 * target; a new attempt alone resolves a channel and stages an install. It
 * selects a target that migrates the data after a restore point; data newer
 * than the target reads stays refused, and `release use` is the way back,
 * which restores the migration backup. Every attempt, whatever its outcome,
 * then removes the installs the home no longer keeps (`prunedAfter`), once
 * it has swept and listed the update records: an attempt that ends before
 * that, by a failure, a defect or an interruption, removes nothing, since a
 * later read could miss what the failed one would have kept.
 */
export const updateRelease = (input: UpdateInput) =>
  Effect.gen(function* () {
    yield* requireSupportedPlatform(input.platform);
    const layout = yield* resolveHome(input.layout);
    const listed = yield* Ref.make(false);
    return yield* withInstallLock(
      layout,
      reconciled({ ...input, layout }, listed).pipe(
        prunedAfter(layout, {
          command: (result: UpdateResult) => [result.to],
          facts: Effect.flatMap(Ref.get(listed), (done) =>
            done
              ? homeFacts(layout, listUpdates)
              : Effect.fail(refuse("Maia could not list its update records.")),
          ),
        }),
      ),
    );
  });
