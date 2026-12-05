import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type {
  BrowserRequest,
  BrowserResult,
  BrowserService,
} from "./service.js";

type Services = {
  readonly browser?: BrowserService;
  readonly profile: string;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Driving a Session's browser needs the operator without an Invocation attachment, or the Session's own credential.",
  );

/**
 * The operator drives any Session's browser; receipts name the operator's
 * actor. A Session's own credential takes the Session principal path.
 */
export const executeBrowserRequest = Effect.fn("Browser.executeRequest")(
  function* (
    services: Services,
    request: BrowserRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<BrowserResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    if (services.browser === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "browser_not_installed",
          "This Node runs no browser.",
        ),
      );
    return yield* services.browser.execute(
      { actorId: client.actorId },
      request,
    );
  },
);
