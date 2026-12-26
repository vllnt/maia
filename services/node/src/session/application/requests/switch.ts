import type { Session } from "@maiaos/protocol";
import { Effect } from "effect";

import { commitFencedSwitch } from "../switch/fence/index.js";
import {
  type InPlaceSwitchServices,
  resolveInPlacePlan,
  type SwitchConfirmation,
  type SwitchConfirmResult,
  switchDigest,
  type SwitchTarget,
} from "../switch/index.js";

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

export { drainRuntimeUnder } from "../switch/fence/index.js";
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
