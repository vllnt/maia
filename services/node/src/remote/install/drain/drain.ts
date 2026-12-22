import { openNodeBridge } from "@maiaos/sdk/node/effect";
import { Context, type Duration, Effect, Exit, Ref } from "effect";
import { constUndefined } from "effect/Function";

import { RemoteCommand } from "../../command/index.js";
import {
  renderBridgeScript,
  type ServiceDefinition,
} from "../../host/index.js";
import { assertResources } from "../health/index.js";
import { type RemoteInstallError, unitIsActive } from "../step/index.js";

import {
  type DrainClient,
  drainFailure,
  type OpenClient,
  reconnecting,
} from "./client.js";
import {
  type Held,
  placeAll,
  projectIds,
  releaseAll,
  stuckHolds,
} from "./holds.js";
import {
  type BusyRestart,
  DEFAULT_DRAIN,
  deferWhileBusy,
  type DrainOptions,
  settled,
} from "./idle.js";

/**
 * The busy restart the update asks of the drains that run inside it. A drain
 * outside it finds none and defers a busy Node.
 */
export class BusyRestartRequest extends Context.Reference<
  BusyRestart | undefined
>("@maiaos/node/remote/BusyRestartRequest", {
  defaultValue: constUndefined,
}) {}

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
