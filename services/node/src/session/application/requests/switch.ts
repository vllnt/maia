import type { Session } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  type InPlaceCommitInput,
  type InPlaceSwitchServices,
  resolveInPlacePlan,
  type SwitchConfirmation,
  type SwitchConfirmResult,
  type SwitchDatabase,
  switchDigest,
  type SwitchTarget,
} from "../switch/index.js";

/** Drains a runtime under `stillWanted` and fails retryably if teardown times out. */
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
    yield* database.launches.cancel(options.sessionId, options.stillWanted);
    if (!(yield* stopRuntime(options.stillWanted)))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "saturated",
          `The Session's previous runtime is still stopping; retry the ${options.noun}.`,
          true,
        ),
      );
  },
);

/** Previews an in-place switch without mutating storage. */
export const previewInPlaceSwitch = Effect.fn("Session.previewInPlaceSwitch")(
  function* (
    services: InPlaceSwitchServices,
    source: Session,
    target: SwitchTarget,
  ) {
    const plan = yield* resolveInPlacePlan(services, source, target);
    const { goalCarried } = yield* services.database.inPlaceSwitch.preview({
      expectedRevision: source.revision,
      ...plan,
      sessionId: source.id,
    });
    return { goalCarried, path: plan.path };
  },
);

const commitFencedSwitch = Effect.fn("Session.commitFencedSwitch")(function* (
  services: InPlaceSwitchServices,
  source: Session,
  input: InPlaceCommitInput,
) {
  const { inPlaceSwitch } = services.database;
  const fenced = yield* inPlaceSwitch.fence(input);
  const fenceTarget = {
    sessionId: source.id,
    stopRevision: fenced.stopRevision,
  };
  const onAbort = () =>
    fenced.hadActivation
      ? inPlaceSwitch.markStopped(fenceTarget).pipe(Effect.ignore)
      : Effect.void;
  const stillWanted = services.database
    .readSessionStopRevision(source.id)
    .pipe(Effect.map((current) => current === fenced.stopRevision));
  yield* drainRuntimeUnder(
    services.database,
    (wanted) => services.stopRuntime(source, wanted),
    { noun: "switch", sessionId: source.id, stillWanted },
  ).pipe(Effect.tapError(onAbort));
  return yield* inPlaceSwitch.commit(input).pipe(Effect.tapError(onAbort));
});

const launchCommittedSwitch = Effect.fn("Session.launchCommittedSwitch")(
  function* (services: InPlaceSwitchServices, out: SwitchConfirmResult) {
    if (out.delivery !== "new" || out.session.state !== "starting") return out;
    const failed = yield* services.scheduleActivation(out.session.id).pipe(
      Effect.as(false),
      Effect.catch(() => Effect.succeed(true)),
    );
    if (!failed) return out;
    const { session } = yield* services.database.showSession(out.session.id);
    return { ...out, session };
  },
);

/** In-place switch: replay first, verify proof, fence and drain, commit atomically, then launch. */
export const confirmInPlaceSwitch = Effect.fn("Session.confirmInPlaceSwitch")(
  function* (services: InPlaceSwitchServices, p: SwitchConfirmation) {
    const requestDigest = switchDigest(services.actorId, p);
    const base = {
      actorId: services.actorId,
      commandId: p.commandId,
      requestDigest,
      sessionId: p.sessionId,
    };
    const replayed = yield* services.database.inPlaceSwitch.replay(base);
    if (replayed) return replayed;
    const { session: source } = yield* services.database.showSession(
      p.sessionId,
    );
    yield* services.requireConfirmation(source, {
      digest: requestDigest,
      parameters: p,
    });
    const plan = yield* resolveInPlacePlan(services, source, p.target);
    const out = yield* commitFencedSwitch(services, source, {
      ...base,
      expectedRevision: p.expectedRevision,
      ...plan,
    });
    return yield* launchCommittedSwitch(services, out);
  },
);

export {
  inPlaceSwitchedTarget,
  type InPlaceSwitchServices,
  isSameBinding,
  selectPiProvider,
  switchDigest,
  type SwitchedExecutor,
  switchedExecutor,
  type SwitchTarget,
} from "../switch/index.js";
