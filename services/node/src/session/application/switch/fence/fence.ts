import type { Session } from "@maiaos/protocol";
import { Effect, Exit } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import type {
  InPlaceCommitInput,
  InPlaceSwitchServices,
  SwitchDatabase,
} from "../index.js";

/**
 * Drains a runtime under `stillWanted` and fails retryably if teardown times
 * out; answers the count of launches in flight it ended.
 */
export const drainRuntimeUnder = Effect.fn("Session.drainRuntimeUnder")(
  function* (
    database: Pick<SwitchDatabase, "launches">,
    stopRuntime: (
      stillWanted: Effect.Effect<boolean, NodeRuntimeError>,
    ) => Effect.Effect<boolean, NodeRuntimeError>,
    options: {
      readonly noun: "resume" | "switch";
      readonly sessionId: string;
      readonly stillWanted: Effect.Effect<boolean, NodeRuntimeError>;
    },
  ) {
    const cancelled = yield* database.launches.cancel(
      options.sessionId,
      options.stillWanted,
    );
    if (!(yield* stopRuntime(options.stillWanted)))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "saturated",
          `The Session's previous runtime is still stopping; retry the ${options.noun}.`,
          true,
        ),
      );
    return cancelled;
  },
);

/** Takes the Session's fence for this switch and names what the switch holds. */
const takeFence = (
  services: InPlaceSwitchServices,
  source: Session,
  input: InPlaceCommitInput,
) =>
  services.database.inPlaceSwitch.fence(input).pipe(
    Effect.map(({ stopRevision }) => ({
      commandId: input.commandId,
      sessionId: source.id,
      stopRevision,
    })),
  );

/**
 * Fences the Session for this switch, drains its runtime while the switch
 * still holds the fence, and commits. Taking the fence and arming its abort
 * are one uninterruptible step, so any failure or interruption after the
 * fence aborts, and the abort stops the Session while this switch still
 * holds the fence, never after.
 */
export const commitFencedSwitch = Effect.fn("Session.commitFencedSwitch")(
  function* (
    services: InPlaceSwitchServices,
    source: Session,
    input: InPlaceCommitInput,
  ) {
    const { inPlaceSwitch } = services.database;
    return yield* Effect.acquireUseRelease(
      takeFence(services, source, input),
      (held) =>
        drainRuntimeUnder(
          services.database,
          (wanted) => services.stopRuntime(source, wanted),
          {
            noun: "switch",
            sessionId: source.id,
            stillWanted: inPlaceSwitch.holds(held),
          },
        ).pipe(
          Effect.andThen(
            inPlaceSwitch.commit({ ...input, stopRevision: held.stopRevision }),
          ),
        ),
      (held, exit) =>
        Exit.isFailure(exit)
          ? inPlaceSwitch.markStopped(held).pipe(Effect.ignore)
          : Effect.void,
    );
  },
);
