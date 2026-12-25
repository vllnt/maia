import { DateTime, Effect } from "effect";

import {
  apply,
  databasePlace,
  forwardPlan,
  type Live,
  namesRecord,
  planInput,
  receipt,
  requireSpace,
  sameSelection,
  type UpdateInput,
  type UpdateResult,
} from "./apply.js";
import { quoted, refuse, type ReleaseLayout } from "./base/index.js";
import {
  installLocked,
  recoverStaging,
  requireSupportedPlatform,
  resolveHome,
  resolveRequest,
} from "./install/index.js";
import {
  nextSelection,
  requireBoundProfile,
  type UsePlan,
} from "./install/index.js";
import { prunedAfter } from "./store/index.js";
import {
  homeFacts,
  readStatus,
  type ReleaseStatus,
  withInstallLock,
} from "./store/index.js";
import {
  listUpdates,
  newUpdateId,
  sweepUpdates,
  UPDATE_FORMAT,
  type UpdateRecord,
  writeUpdate,
} from "./store/index.js";
export {
  COMMIT_BYTES,
  INSTALL_PEAK_BYTES,
  RESERVE_BYTES,
  type UpdateConfirmation,
  type UpdateInput,
  type UpdateResult,
} from "./apply.js";

const CONFIRMATION_MINUTES = 10;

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

/** Under the install lock, settles unfinished work before anything else resolves or installs. */
const reconciled = (input: UpdateInput) =>
  Effect.gen(function* () {
    const status = yield* readStatus(input.layout);
    const { installed, selection } = status;
    yield* requireBoundProfile(selection, input.profile);
    yield* sweepUpdates(input.layout);
    const listed = yield* listUpdates(input.layout);
    const pending = listed.find(({ phase }) => phase === "applying");
    if (
      pending !== undefined &&
      !sameSelection(selection, pending.selectionAfter)
    ) {
      return yield* settle(input, pending);
    }
    const { landed, records } = yield* markLanded(
      input.layout,
      listed,
      pending,
    );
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
 * then removes the installs the home no longer keeps (`prunedAfter`).
 */
export const updateRelease = (input: UpdateInput) =>
  Effect.gen(function* () {
    yield* requireSupportedPlatform(input.platform);
    const layout = yield* resolveHome(input.layout);
    return yield* withInstallLock(
      layout,
      reconciled({ ...input, layout }).pipe(
        prunedAfter(layout, {
          command: (result: UpdateResult) => [result.to],
          facts: homeFacts(layout, listUpdates),
        }),
      ),
    );
  });
