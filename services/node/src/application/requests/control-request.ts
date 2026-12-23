import type {
  LocalNodeSuccessResult,
  SessionCreateResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  createSessionRequest,
  executeChildSessionRequest,
  type SessionCreator,
} from "../../session/application/index.js";
import {
  executeQueueRequest,
  sendTurnRequest,
} from "../../session/turn/application/index.js";
import type {
  ControlServices,
  LocalControlCommandContext,
  LocalControlRequest,
} from "../handlers/index.js";
import {
  executeFeatureControlRequest,
  sendingTurnServices,
  sessionRequestServices,
  turnRequestServices,
} from "../handlers/index.js";

export { goalSteer, sessionBackgroundServices } from "../handlers/index.js";
import {
  type ChildDriveRequest,
  isChildQueueRequest,
} from "../session-request/index.js";

export type {
  ControlServices,
  LocalControlCommandContext,
} from "../handlers/index.js";

/** A Session's own credential creates a child; the Node stamps its actor and parent. */
export const executeChildSessionCreate = Effect.fn(
  "LocalControl.executeChildSessionCreate",
)(function* (
  services: ControlServices,
  request: Extract<LocalControlRequest, { readonly method: "session.create" }>,
  creator: SessionCreator,
): Effect.fn.Return<
  SessionCreateResult,
  NodeRuntimeError,
  RepositoryInspector
> {
  const inspector = yield* RepositoryInspector;
  return yield* createSessionRequest(
    sessionRequestServices(services, inspector),
    request,
    creator,
  );
});

/** A parent Session shows, starts, steers or stops its own child and changes its queue (D-151); receipts name the parent. */
export const executeChildSessionDrive = Effect.fn(
  "LocalControl.executeChildSessionDrive",
)(function* (
  services: ControlServices,
  request: ChildDriveRequest,
  actorId: string,
): Effect.fn.Return<
  LocalNodeSuccessResult,
  NodeRuntimeError,
  RepositoryInspector
> {
  if (request.method === "turn.send")
    return yield* sendTurnRequest(
      yield* sendingTurnServices(services),
      request,
      actorId,
    );
  if (isChildQueueRequest(request))
    return yield* executeQueueRequest(
      turnRequestServices(services),
      request,
      actorId,
    );
  const inspector = yield* RepositoryInspector;
  return yield* executeChildSessionRequest(
    sessionRequestServices(services, inspector),
    request,
    actorId,
  );
});

const normalizeCommandContext = (
  context: LocalControlCommandContext | string,
): LocalControlCommandContext =>
  typeof context === "string" ? { commandId: context } : context;

export const executeLocalControlRequest = Effect.fn(
  "LocalControl.executeRequest",
)(function* (
  services: ControlServices,
  request: LocalControlRequest,
  rawContext: LocalControlCommandContext | string,
): Effect.fn.Return<
  LocalNodeSuccessResult,
  NodeRuntimeError,
  RepositoryInspector
> {
  return yield* executeFeatureControlRequest(
    services,
    request,
    normalizeCommandContext(rawContext),
  );
});
