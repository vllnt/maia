import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import type {
  MaiaFeatureNodeHandler,
  MaiaFeatureNodeHandlerMethod,
} from "@maiaos/protocol/feature-registry";

import { executeVoiceRequest } from "../voice/application.js";

export const NODE_FEATURE_HANDLERS = {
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
