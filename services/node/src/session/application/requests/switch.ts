import type { Session } from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import { requireConfirmation } from "../../preview-proof/index.js";
import { scheduleNewSessionActivation } from "../activation/index.js";
import { commitFencedSwitch } from "../switch/fence/index.js";
import {
  type InPlaceSwitchServices,
  resolveInPlacePlan,
  type SwitchConfirmation,
  type SwitchConfirmResult,
  switchDigest,
  type SwitchTarget,
} from "../switch/index.js";

import {
  activationServices,
  createSessionRequest,
  type ForkBinding,
  forkBinding,
  forkCreateRequest,
  LOCAL_USER_ACTOR_ID,
  priorCreation,
  requireRoomUnlessCreated,
  requireSuccessorStart,
  runtimeFor,
  sealedPreview,
  type SessionRequest,
  type SessionRequestServices,
  successorOf,
} from "./operations/index.js";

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

/** The create a switch sends: the source's work on the successor's binding, in the source's role. */
const switchCreation = Effect.fn("Session.switchCreation")(function* (
  services: SessionRequestServices,
  source: Session,
  input: { readonly binding: ForkBinding; readonly commandId: string },
) {
  return forkCreateRequest(source, {
    ...input,
    role: (yield* services.database.readSessionLineage(source.id)).role,
    selection:
      (yield* services.database.readSessionToolSelection(source.id)) ?? {},
  });
});

type SwitchPreviewInput = Extract<
  SessionRequest,
  { readonly method: "session.switch.preview" }
>["parameters"];
type SwitchConfirmInput = Extract<
  SessionRequest,
  { readonly method: "session.switch.confirm" }
>["parameters"];

const inPlaceSwitchServices = (services: SessionRequestServices) => ({
  ...services,
  actorId: LOCAL_USER_ACTOR_ID,
  requireConfirmation: (
    source: Session,
    input: { readonly digest: string; readonly parameters: SwitchConfirmInput },
  ) => requireConfirmation(services, source, { ...input, operation: "switch" }),
  scheduleActivation: (sessionId: string) =>
    scheduleNewSessionActivation(activationServices(services), sessionId),
  stopRuntime: (
    source: Session,
    stillWanted: Effect.Effect<boolean, NodeRuntimeError>,
  ) =>
    runtimeFor(services, source)?.stopSession?.(source.id, stillWanted) ??
    Effect.succeed(true),
});

const previewSwitchTarget = Effect.fn("Session.previewSwitchTarget")(function* (
  services: SessionRequestServices,
  source: Session,
  parameters: SwitchPreviewInput,
) {
  if (parameters.mode === "in-place")
    return yield* previewInPlaceSwitch(
      inPlaceSwitchServices(services),
      source,
      parameters.target,
    );
  const binding = yield* forkBinding(
    services.executors,
    source,
    parameters.target,
  );
  const create = yield* switchCreation(services, source, {
    binding,
    commandId: parameters.commandId,
  });
  yield* requireRoomUnlessCreated(services, create, binding);
  return { goalCarried: false, path: binding.path };
});

/** What a switch will do, refused here when the target's executor lacks a capability; nothing persists until the confirmation. */
export const switchPreviewRequest = Effect.fn("Session.switchPreview")(
  function* (
    services: SessionRequestServices,
    request: { readonly parameters: SwitchPreviewInput },
  ) {
    const { commandId, mode, sessionId, target } = request.parameters;
    const { session: source } = yield* services.database.showSession(sessionId);
    const { goalCarried, path } = yield* previewSwitchTarget(
      services,
      source,
      request.parameters,
    );
    const bound = {
      commandId,
      expectedRevision: source.revision,
      ...(mode ? { mode } : {}),
      sessionId,
      target,
    };
    const sealed = yield* sealedPreview(services, {
      inputDigest: switchDigest(LOCAL_USER_ACTOR_ID, bound),
      path,
    });
    return {
      ...bound,
      ...(goalCarried ? { goalCarried: true } : {}),
      ...sealed,
      method: "session.switch.preview" as const,
    };
  },
);

/** A new switch confirmation is one this Node minted, for a successor it has room to start. */
const requireSwitchConfirmation = (
  services: SessionRequestServices,
  source: Session,
  input: {
    readonly binding: ForkBinding;
    readonly parameters: SwitchConfirmInput;
  },
) =>
  requireConfirmation(services, source, {
    digest: switchDigest(LOCAL_USER_ACTOR_ID, input.parameters),
    operation: "switch",
    parameters: input.parameters,
  }).pipe(Effect.andThen(requireSuccessorStart(services, input.binding)));

const confirmSuccessorSwitch = Effect.fn("Session.confirmSuccessorSwitch")(
  function* (services: SessionRequestServices, parameters: SwitchConfirmInput) {
    const { session: source } = yield* services.database.showSession(
      parameters.sessionId,
    );
    const binding = yield* forkBinding(
      services.executors,
      source,
      parameters.target,
    );
    const create = yield* switchCreation(services, source, {
      binding,
      commandId: parameters.commandId,
    });
    const prior = yield* priorCreation(services, create);
    if (prior === undefined)
      yield* requireSwitchConfirmation(services, source, {
        binding,
        parameters,
      });
    const created = prior ?? (yield* createSessionRequest(services, create));
    return {
      ...(yield* successorOf(services, source, { binding, created })),
      method: "session.switch.confirm" as const,
    };
  },
);

export const switchConfirmRequest = (
  services: SessionRequestServices,
  request: { readonly parameters: SwitchConfirmInput },
) =>
  request.parameters.mode === "in-place"
    ? confirmInPlaceSwitch(inPlaceSwitchServices(services), request.parameters)
    : confirmSuccessorSwitch(services, request.parameters);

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
