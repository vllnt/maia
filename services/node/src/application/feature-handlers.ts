import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import type {
  MaiaFeatureNodeHandler,
  MaiaFeatureNodeHandlerMethod,
} from "@maiaos/protocol/feature-registry";

import { executeProjectWorkspaceContainerRequest } from "../project-workspace/application/requests.js";
import { executeSessionRequest } from "../session/application/requests.js";
import { executeVoiceRequest } from "../voice/application.js";

// Read projections narrow existing executors; they register no new authority.
const containerReads = (
  services: Parameters<typeof executeProjectWorkspaceContainerRequest>[0],
  request: Extract<
    Parameters<typeof executeProjectWorkspaceContainerRequest>[1],
    { readonly method: "container.list" | "container.show" }
  >,
) => executeProjectWorkspaceContainerRequest(services, request);
const sessionReads = (
  services: Parameters<typeof executeSessionRequest>[0],
  request: Extract<
    Parameters<typeof executeSessionRequest>[1],
    { readonly method: "session.list" | "session.show" }
  >,
) => executeSessionRequest(services, request);

export const NODE_FEATURE_HANDLERS = {
  container: containerReads,
  session: sessionReads,
  voice: executeVoiceRequest,
} as const satisfies Record<MaiaFeatureNodeHandler, unknown>;

type AssertExact<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : never
  : never;

type HandlerRequest<THandler> = THandler extends (
  ...arguments_: infer TArguments
) => unknown
  ? TArguments[1]
  : never;
type HandlerRequestMethod<THandler> =
  HandlerRequest<THandler> extends {
    readonly method: infer TMethod;
  }
    ? TMethod
    : never;
type InvalidNodeFeatureHandler = {
  [THandler in MaiaFeatureNodeHandler]: [
    AssertExact<
      MaiaFeatureNodeHandlerMethod<THandler>,
      Extract<
        HandlerRequestMethod<(typeof NODE_FEATURE_HANDLERS)[THandler]>,
        LocalNodeRequestPayload["method"]
      >
    >,
  ] extends [never]
    ? THandler
    : never;
}[MaiaFeatureNodeHandler];

export const NODE_FEATURE_HANDLER_METHODS_ARE_EXACT: [
  InvalidNodeFeatureHandler,
] extends [never]
  ? true
  : never = true;
