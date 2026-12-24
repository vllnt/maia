import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  encodeSelection,
  refuse,
  type ReleaseLayout,
  type Selection,
} from "./base/index.js";
import { requireRoom } from "./disk/index.js";
import {
  commit,
  locateDatabase,
  planFor,
  type PlanInput,
  type UsePlan,
  withProfileLock,
} from "./install/index.js";
import {
  type Actor,
  canonicalPath,
  type PruneReport,
  type UpdateRecord,
  writeUpdate,
} from "./store/index.js";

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

export type Live = Effect.Success<ReturnType<typeof planFor>>;

export const planInput = (input: UpdateInput, target: string): PlanInput => ({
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

export const sameSelection = (
  left: Selection | undefined,
  right: Selection | undefined,
): boolean => selectionText(left) === selectionText(right);

export const namesRecord = (request: string, record: UpdateRecord): boolean =>
  request === record.request || request === record.to;

export const requireSpace = (layout: ReleaseLayout, installs: boolean) =>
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
export const receipt = (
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
export const forwardPlan = (input: Parameters<typeof planFor>[0]) =>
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
export const databasePlace = (input: UpdateInput) =>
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
export const apply = (input: UpdateInput, record: UpdateRecord) =>
  withProfileLock(
    input,
    Effect.gen(function* () {
      const live = yield* forwardPlan(planInput(input, record.to));
      yield* requireUnchanged(input, record, live);
      yield* commitRecorded(input, record, live);
      return applied(record, live.plan);
    }),
  );
