import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { ProviderPoolService } from "./service.js";

type ProviderRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: "provider.pool.list" }
>;

export const executeProviderRequest = Effect.fn("Provider.executeRequest")(
  function* (
    service: ProviderPoolService,
    _request: ProviderRequest,
  ): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
    return yield* service.list;
  },
);
