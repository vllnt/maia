import type {
  HoldPlaceConfirmParameters,
  HoldPlacePreviewParameters,
  HoldReleaseConfirmParameters,
  HoldReleasePreviewParameters,
} from "@maiaos/protocol";
import { MAX_HOLD_TARGETS } from "@maiaos/protocol";
import { openNodeBridge } from "@maiaos/sdk/node/effect";
import { Cause, Context, Duration, Effect, Exit, Ref, Schedule } from "effect";
import { constUndefined } from "effect/Function";

import { UPDATE_HOLD_REASON } from "../../hold/index.js";
import { RemoteCommand } from "../command/index.js";
import { renderBridgeScript, type ServiceDefinition } from "../host/index.js";

import { RemoteInstallError } from "./error.js";
import { assertResources } from "./resources.js";
import { unitIsActive } from "./steps.js";

/**
 * Session states in which a restart cuts off work: a start, a stop, a
 * recovery or a turn waiting for approval. A started `running` Session
 * counts as busy while it has an active or queued turn.
 */
const TRANSITIONAL_STATES = [
  "recovering",
  "starting",
  "stopping",
  "waiting-approval",
] as const;
const RUNNING_STATES = ["running"] as const;
const SESSION_READS = 8;
const PAGE = 100;
const RETRY_DELAY = Duration.millis(200);

type Confirmation = { readonly inputDigest: string; readonly proof: string };
type Options = { readonly messageId: string };
type Call<TParameters, TResult> = (
  parameters: TParameters,
  options: Options,
) => Effect.Effect<TResult, unknown>;
type Listed = { readonly items: readonly { readonly id: string }[] };
type Page = Listed & { readonly nextCursor?: string };

/** The Node operations a drain uses, as the bridge's client offers them. */
export type DrainClient = {
  readonly confirmHoldPlace: Call<
    HoldPlaceConfirmParameters,
    { readonly hold: { readonly id: string; readonly revision: string } }
  >;
  readonly confirmHoldRelease: Call<HoldReleaseConfirmParameters, unknown>;
  readonly listHolds: Call<
    {
      readonly afterCursor?: string;
      readonly limit: number;
      readonly state: "active";
    },
    Page
  >;
  readonly listProjects: Call<{ readonly limit: number }, Page>;
  readonly listSessions: Call<
    {
      readonly afterCursor?: string;
      readonly limit: number;
      readonly states: readonly (
        (typeof RUNNING_STATES)[number] | (typeof TRANSITIONAL_STATES)[number]
      )[];
    },
    Page
  >;
  readonly listTurnQueue: Call<
    { readonly sessionId: string },
    { readonly activeTurn?: unknown; readonly queue: readonly unknown[] }
  >;
  readonly previewHoldPlace: Call<
    HoldPlacePreviewParameters,
    Confirmation & { readonly holdId: string }
  >;
  readonly previewHoldRelease: Call<HoldReleasePreviewParameters, Confirmation>;
};

/**
 * A request to restart a Node that stays busy. The drain skips the idle wait,
 * places its holds, gives running turns the settle wait and then goes ahead
 * whatever is still busy; `cut` then holds the count of busy Sessions.
 */
export type BusyRestart = { readonly cut: Ref.Ref<number> };

/**
 * The busy restart the update asks of the drains that run inside it. A drain
 * outside it finds none and defers a busy Node.
 */
export class BusyRestartRequest extends Context.Reference<
  BusyRestart | undefined
>("@maiaos/node/remote/BusyRestartRequest", {
  defaultValue: constUndefined,
}) {}

export type DrainOptions = {
  /** Restarts the Node while Sessions are still busy, once the holds and the settle wait are through. */
  readonly busyRestart?: BusyRestart;
  /**
   * How long to wait for the Node to have no busy Session before the drain
   * places a hold. Zero defers the update at the first busy check.
   */
  readonly idleWait: Duration.Duration;
  readonly poll: Duration.Duration;
  readonly wait: Duration.Duration;
};

/**
 * How often the idle wait checks the Node. Every check opens bridge
 * connections, one SSH session each, so 15 seconds keeps a 10-minute wait to
 * about 40 checks while a Session that ends is still noticed within 15
 * seconds.
 */
export const IDLE_POLL = Duration.seconds(15);

/**
 * No idle wait: a busy Node defers the update at the first check, as an
 * install run by hand does. A Node that is idle then waits at most 30
 * seconds, checking every 5 seconds, for a Session that was starting or
 * stopping to settle; work that runs longer defers the update.
 */
export const DEFAULT_DRAIN: DrainOptions = {
  idleWait: Duration.zero,
  poll: Duration.seconds(5),
  wait: Duration.seconds(30),
};

const drainFailure = (message: string, detail?: string) =>
  new RemoteInstallError({
    code: "step_failed",
    ...(detail === undefined ? {} : { detail }),
    message,
  });

const asDrainFailure = (message: string) => (): RemoteInstallError =>
  drainFailure(message);

/** Every Project ID; a Node with more than one page fails the drain closed. */
const projectIds = (client: DrainClient) =>
  client.listProjects({ limit: PAGE }, { messageId: "update-projects" }).pipe(
    Effect.mapError(asDrainFailure("The Node did not list its Projects.")),
    Effect.flatMap((result) =>
      result.nextCursor === undefined
        ? Effect.succeed(result.items.map((item) => item.id))
        : Effect.fail(drainFailure(`More than ${String(PAGE)} Projects.`)),
    ),
  );

const chunks = (ids: readonly string[]): readonly (readonly string[])[] =>
  Array.from({ length: Math.ceil(ids.length / MAX_HOLD_TARGETS) }, (_, index) =>
    ids.slice(index * MAX_HOLD_TARGETS, (index + 1) * MAX_HOLD_TARGETS),
  );

const withProof = <TBase extends object>(
  base: TBase,
  preview: Confirmation,
) => ({ ...base, inputDigest: preview.inputDigest, proof: preview.proof });

type Held = {
  readonly commandId: string;
  readonly id: string;
  readonly revision: string;
};

/** Retries a transient failure twice; every drain command is idempotent by its command ID. */
const retried = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  effect.pipe(
    Effect.retry({ schedule: Schedule.spaced(RETRY_DELAY), times: 2 }),
  );

const placeInput = (commandId: string, ids: readonly string[]) => ({
  commandId,
  reason: UPDATE_HOLD_REASON,
  running: "keep" as const,
  targets: ids.map((id) => ({ id, kind: "project" as const })),
});

const holdNotConfirmed = () =>
  new RemoteInstallError({
    code: "step_failed",
    message: "The Node did not confirm the update hold.",
    remedy:
      "A hold may be active; maia hold list shows it and maia hold release lifts it.",
  });

/** Every ID a paged listing returns; a failed page fails the whole read. */
const collectIds = (
  page: (cursor: string | undefined) => Effect.Effect<Page, unknown>,
  cursor?: string,
  seen: readonly string[] = [],
): Effect.Effect<readonly string[], unknown> =>
  page(cursor).pipe(
    Effect.flatMap((result) => {
      const ids = [...seen, ...result.items.map((item) => item.id)];
      return result.nextCursor === undefined
        ? Effect.succeed(ids)
        : collectIds(page, result.nextCursor, ids);
    }),
  );

const withCursor = (cursor: string | undefined) =>
  cursor === undefined ? {} : { afterCursor: cursor };

const activeHoldIds = (client: DrainClient) =>
  collectIds((cursor) =>
    client.listHolds(
      { ...withCursor(cursor), limit: PAGE, state: "active" },
      { messageId: `update-holds-${cursor ?? "first"}` },
    ),
  );

const heldAs = (commandId: string, hold: Omit<Held, "commandId">): Held => ({
  commandId,
  id: hold.id,
  revision: hold.revision,
});

/**
 * Confirms the previewed placement, repeating the exact confirmation (same
 * command ID, digest and proof) after a transient failure. If every attempt
 * fails, the Node may have committed the hold and dropped the response, so
 * Maia searches the active holds for the preview's hold ID.
 */
const confirmPlace = (
  client: DrainClient,
  place: ReturnType<typeof placeInput>,
  preview: Confirmation & { readonly holdId: string },
): Effect.Effect<Held, RemoteInstallError> =>
  retried(
    client.confirmHoldPlace(withProof(place, preview), {
      messageId: `${place.commandId}-confirm`,
    }),
  ).pipe(
    Effect.map(({ hold }) => heldAs(place.commandId, hold)),
    Effect.catch(() =>
      activeHoldIds(client).pipe(
        Effect.filterOrFail(
          (active) => active.includes(preview.holdId),
          () => holdNotConfirmed(),
        ),
        Effect.map(() =>
          heldAs(place.commandId, { id: preview.holdId, revision: "1" }),
        ),
      ),
    ),
    Effect.mapError(holdNotConfirmed),
  );

/** Records a hold, or replaces its earlier record by ID. */
const record = (placed: Ref.Ref<readonly Held[]>, held: Held) =>
  Ref.update(placed, (current) => [
    ...current.filter((other) => other.id !== held.id),
    held,
  ]);

/**
 * Places one hold. The preview names the hold before anything commits, so
 * `placed` records it before the confirmation runs: an interrupt or a lost
 * answer after the Node committed still leaves it to the cleanup.
 */
const placeHold = (
  client: DrainClient,
  commandId: string,
  target: {
    readonly ids: readonly string[];
    readonly placed: Ref.Ref<readonly Held[]>;
  },
): Effect.Effect<void, RemoteInstallError> => {
  const place = placeInput(commandId, target.ids);
  return retried(
    client.previewHoldPlace(place, { messageId: `${commandId}-preview` }),
  ).pipe(
    Effect.mapError(holdNotConfirmed),
    Effect.tap((preview) =>
      record(
        target.placed,
        heldAs(commandId, { id: preview.holdId, revision: "1" }),
      ),
    ),
    Effect.flatMap((preview) => confirmPlace(client, place, preview)),
    Effect.flatMap((held) => record(target.placed, held)),
  );
};

/** Places one hold per chunk and records each in `placed` before it commits. */
const placeAll = (
  client: DrainClient,
  target: { readonly base: string; readonly ids: readonly string[] },
  placed: Ref.Ref<readonly Held[]>,
) =>
  Effect.forEach(
    chunks(target.ids),
    (chunk, index) =>
      placeHold(client, `${target.base}-${String(index)}`, {
        ids: chunk,
        placed,
      }),
    { discard: true },
  );

const releaseOnce = (client: DrainClient, held: Held) => {
  const release = {
    commandId: `${held.commandId}-release`,
    expectedRevision: held.revision,
    holdId: held.id,
  };
  return retried(
    client.previewHoldRelease(release, {
      messageId: `${release.commandId}-preview`,
    }),
  ).pipe(
    Effect.flatMap((preview) =>
      retried(
        client.confirmHoldRelease(withProof(release, preview), {
          messageId: `${release.commandId}-confirm`,
        }),
      ),
    ),
  );
};

/**
 * Releases a hold, repeating the exact confirmation after a transient
 * failure. If the release still fails, a hold that no longer appears among the
 * active holds released, and the Node dropped the response.
 */
const releaseHold = (client: DrainClient, held: Held) =>
  releaseOnce(client, held).pipe(
    Effect.catch((error) =>
      activeHoldIds(client).pipe(
        Effect.mapError(() => error),
        Effect.filterOrFail(
          (active) => !active.includes(held.id),
          () => error,
        ),
      ),
    ),
  );

/** Releases what `placed` holds and returns the holds that stay active. */
const releaseAll = (client: DrainClient, placed: Ref.Ref<readonly Held[]>) =>
  Ref.get(placed).pipe(
    Effect.flatMap((holds) =>
      Effect.forEach(holds, (held) =>
        releaseHold(client, held).pipe(
          Effect.match({
            onFailure: () => [held],
            onSuccess: (): readonly Held[] => [],
          }),
        ),
      ),
    ),
    Effect.map((left) => left.flat()),
  );

const stuckHolds = (
  left: readonly Held[],
  outcome: Exit.Exit<void, RemoteInstallError>,
) =>
  new RemoteInstallError({
    code: "step_failed",
    ...(Exit.isFailure(outcome)
      ? { detail: Cause.pretty(outcome.cause).slice(0, 256) }
      : {}),
    message: `The update holds ${left.map((held) => held.id).join(", ")} are still active.`,
    remedy: "Release them with maia hold release; maia hold list shows them.",
  });

class StillBusy {
  readonly _tag = "StillBusy";
  constructor(readonly count: number) {}
}

const sessionsIn = (
  client: DrainClient,
  states: DrainSessionStates,
  cursor?: string,
) =>
  Effect.suspend(() =>
    client.listSessions(
      { ...withCursor(cursor), limit: PAGE, states },
      { messageId: `update-busy-${states.join("-")}-${cursor ?? "first"}` },
    ),
  );

type DrainSessionStates = Parameters<DrainClient["listSessions"]>[0]["states"];

/** Running Sessions with an active or queued turn. */
const withTurns = (client: DrainClient, ids: readonly string[]) =>
  Effect.forEach(
    ids,
    (sessionId) =>
      Effect.suspend(() =>
        client.listTurnQueue(
          { sessionId },
          { messageId: `update-turns-${sessionId}` },
        ),
      ).pipe(
        Effect.map(
          (turns) => turns.activeTurn !== undefined || turns.queue.length > 0,
        ),
      ),
    { concurrency: SESSION_READS },
  ).pipe(Effect.map((busy) => busy.filter(Boolean).length));

const busyCount = (client: DrainClient) =>
  Effect.gen(function* () {
    const stuck = yield* sessionsIn(client, TRANSITIONAL_STATES);
    if (stuck.items.length > 0) return stuck.items.length;
    const running = yield* collectIds((cursor) =>
      sessionsIn(client, RUNNING_STATES, cursor),
    );
    return yield* withTurns(client, running);
  }).pipe(
    Effect.mapError(asDrainFailure("The Node did not list its Sessions.")),
    Effect.flatMap((count) =>
      count === 0 ? Effect.void : Effect.fail(new StillBusy(count)),
    ),
  );

const deferral = (message: string) =>
  new RemoteInstallError({
    code: "busy",
    message,
    remedy:
      "No hold was placed and no Session was touched; the updater tries again on its next run.",
  });

/**
 * Checks the Node every `poll` until no Session is busy. A wait that runs out
 * fails `busy` with the error `timedOut` makes from the wait's length.
 */
const waitUntilIdle = (
  client: DrainClient,
  wait: Pick<DrainOptions, "poll" | "wait">,
  timedOut: (waited: string) => RemoteInstallError,
) =>
  busyCount(client).pipe(
    Effect.retry({
      schedule: Schedule.spaced(wait.poll),
      while: (error) => error._tag === "StillBusy",
    }),
    Effect.catchTag("StillBusy", (busy) =>
      Effect.fail(
        drainFailure(`${String(busy.count)} Sessions are still busy.`),
      ),
    ),
    Effect.timeoutOrElse({
      duration: wait.wait,
      orElse: () => Effect.fail(timedOut(Duration.format(wait.wait))),
    }),
  );

/**
 * Defers the update while any Session is active, before a hold exists: new
 * work is never blocked for an update that cannot start yet. With an idle
 * wait, the check repeats every `IDLE_POLL` until the Node goes idle or the
 * wait runs out; with none, the first busy check defers.
 */
const deferWhileBusy = (client: DrainClient, idleWait: Duration.Duration) =>
  Duration.isZero(idleWait)
    ? busyCount(client).pipe(
        Effect.catchTag("StillBusy", (busy) =>
          Effect.fail(
            deferral(
              `${String(busy.count)} Sessions are active, so the update waits.`,
            ),
          ),
        ),
      )
    : waitUntilIdle(client, { poll: IDLE_POLL, wait: idleWait }, (waited) =>
        deferral(`Sessions did not become idle within ${waited}.`),
      );

const settleTimedOut = (waited: string) =>
  new RemoteInstallError({
    code: "busy",
    message: `Sessions did not finish their work within ${waited}.`,
    remedy: "Skip this update and run it again once the Sessions are idle.",
  });

/** Counts the Sessions still busy now, for a restart that goes ahead with them. */
const countCut = (client: DrainClient, cut: Ref.Ref<number>) =>
  busyCount(client).pipe(
    Effect.catchTag("StillBusy", (busy) => Ref.set(cut, busy.count)),
  );

/**
 * The wait after the holds. A drain fails `busy` when it runs out; a restart
 * that goes ahead counts the Sessions still busy instead and succeeds.
 */
const settled = (client: DrainClient, options: DrainOptions) => {
  const wait = waitUntilIdle(client, options, settleTimedOut);
  const { busyRestart } = options;
  return busyRestart === undefined
    ? wait
    : wait.pipe(
        Effect.catchIf(
          (error) => error.code === "busy",
          () => countCut(client, busyRestart.cut),
        ),
      );
};

/**
 * Defers while a Session is active, with no hold, once the idle wait (none by
 * default) has run out. Otherwise holds every Project so no new work starts,
 * waits until no Session is starting, stopping, recovering or waiting for
 * approval and no running Session has an active or queued turn, then releases
 * the holds (a restart under a hold would leave idle Sessions unresumed). A
 * wait that runs out fails `busy` and still releases; a hold that cannot be
 * released fails the drain and names the hold. With `busyRestart` the drain
 * never defers: it holds, waits the same short time and succeeds with Sessions
 * still busy, after it releases the holds and counts them.
 */
export const drainToIdle = (
  client: DrainClient,
  nonce: string,
  options: DrainOptions = DEFAULT_DRAIN,
): Effect.Effect<void, RemoteInstallError> =>
  Effect.gen(function* () {
    if (options.busyRestart === undefined) {
      yield* deferWhileBusy(client, options.idleWait);
    }
    const ids = yield* projectIds(client);
    const base = `update-${nonce.replaceAll(/[^A-Za-z0-9]/gu, "")}`;
    const stuck = yield* Ref.make<readonly Held[]>([]);
    const outcome = yield* Effect.exit(
      Effect.acquireUseRelease(
        Ref.make<readonly Held[]>([]),
        (placed) =>
          placeAll(client, { base, ids }, placed).pipe(
            Effect.andThen(settled(client, options)),
          ),
        (placed) =>
          releaseAll(client, placed).pipe(
            Effect.flatMap((left) => Ref.set(stuck, left)),
          ),
      ),
    );
    const left = yield* Ref.get(stuck);
    if (left.length > 0) return yield* Effect.fail(stuckHolds(left, outcome));
    if (Exit.isFailure(outcome)) return yield* Effect.failCause(outcome.cause);
  });

const bridgeFailure = () =>
  drainFailure("The Node is running but its bridge did not open.");

/** Runs `use` on a client; every call may use a connection of its own. */
export type OpenClient = <TValue>(
  use: (client: DrainClient) => Effect.Effect<TValue, unknown>,
) => Effect.Effect<TValue, unknown>;

/**
 * A client whose every call opens its own connection. A retry or a lookup
 * after a dropped connection then reaches the Node again, with the same
 * confirmation and command ID, instead of calling a closed client.
 */
export const reconnecting = (open: OpenClient): DrainClient => ({
  confirmHoldPlace: (parameters, options) =>
    open((client) => client.confirmHoldPlace(parameters, options)),
  confirmHoldRelease: (parameters, options) =>
    open((client) => client.confirmHoldRelease(parameters, options)),
  listHolds: (parameters, options) =>
    open((client) => client.listHolds(parameters, options)),
  listProjects: (parameters, options) =>
    open((client) => client.listProjects(parameters, options)),
  listSessions: (parameters, options) =>
    open((client) => client.listSessions(parameters, options)),
  listTurnQueue: (parameters, options) =>
    open((client) => client.listTurnQueue(parameters, options)),
  previewHoldPlace: (parameters, options) =>
    open((client) => client.previewHoldPlace(parameters, options)),
  previewHoldRelease: (parameters, options) =>
    open((client) => client.previewHoldRelease(parameters, options)),
});

const openBridge =
  (command: RemoteCommand["Service"], service: ServiceDefinition): OpenClient =>
  (use) =>
    Effect.scoped(
      command.spawn(renderBridgeScript(service.launcherPath)).pipe(
        Effect.mapError(bridgeFailure),
        Effect.flatMap((handle) =>
          openNodeBridge(handle).pipe(Effect.mapError(bridgeFailure)),
        ),
        Effect.flatMap((bridge) => use(bridge.client)),
      ),
    );

/**
 * Drains the Node behind `service` over its SSH bridge. A host short of
 * resources defers the update, even for a unit that stays down, because the
 * update starts it. A unit that is down has no work to protect, so the drain
 * then does nothing; a running Node that cannot be
 * reached fails the drain, so the update never restarts a Node it could not
 * check. Each call opens its own bridge, so a dropped connection cannot
 * strand a hold the drain placed. `idleWait` sets how long a busy Node gets to
 * go idle before the update defers; the default is no wait. A
 * `BusyRestartRequest` restarts the Node without that wait, whatever is still
 * busy.
 */
export const drainNode = (
  service: ServiceDefinition,
  nonce: string,
  idleWait: Duration.Duration = DEFAULT_DRAIN.idleWait,
): Effect.Effect<void, RemoteInstallError, RemoteCommand> =>
  Effect.gen(function* () {
    yield* assertResources;
    if (!(yield* unitIsActive(service.unitName))) return;
    const busyRestart = yield* Effect.service(BusyRestartRequest);
    const open = openBridge(yield* RemoteCommand, service);
    yield* open(() => Effect.void).pipe(Effect.mapError(bridgeFailure));
    yield* drainToIdle(reconnecting(open), nonce, {
      ...DEFAULT_DRAIN,
      ...(busyRestart === undefined ? {} : { busyRestart }),
      idleWait,
    });
  });

/**
 * How an update drains the Node. The default asks the real Node over its
 * bridge; a test replaces it when the unit runs a stand-in release.
 */
export class NodeDrain extends Context.Reference<typeof drainNode>(
  "@maiaos/node/remote/NodeDrain",
  { defaultValue: () => drainNode },
) {}

/**
 * Runs `effect` with a drain that gives a busy Node up to `idleWait` to go
 * idle before the install defers. Outside it, the drain keeps its default and
 * never waits, as in a manual install.
 */
export const withIdleWait =
  (idleWait: Duration.Duration) =>
  <TValue, TError, TContext>(
    effect: Effect.Effect<TValue, TError, TContext>,
  ): Effect.Effect<TValue, TError, TContext> =>
    Effect.flatMap(Effect.service(NodeDrain), (drain) =>
      effect.pipe(
        Effect.provideService(NodeDrain, (service, nonce) =>
          drain(service, nonce, idleWait),
        ),
      ),
    );
