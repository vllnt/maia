import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { LiveTerminalRuntimeService } from "../live/index.js";

type TerminalCreateRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: "terminal.create" }
>;

type ActivatedLiveTerminalCreateRequest = Omit<
  TerminalCreateRequest,
  "parameters"
> & {
  readonly parameters: Extract<
    TerminalCreateRequest["parameters"],
    { readonly mode: "interactive" }
  >;
};

export type ActivatedLiveTerminalRequest =
  | ActivatedLiveTerminalCreateRequest
  | Extract<
      LocalNodeRequestPayload,
      {
        readonly method:
          | "terminal.controller.acquire"
          | "terminal.controller.release"
          | "terminal.controller.request"
          | "terminal.controller.request.show"
          | "terminal.input.write"
          | "terminal.session.close"
          | "terminal.session.resize"
          | "terminal.session.signal";
      }
    >;

export const executeLiveTerminalRequest = Effect.fn(
  "LiveTerminal.executeRequest",
)(function* (
  runtime: LiveTerminalRuntimeService,
  request: ActivatedLiveTerminalRequest,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  switch (request.method) {
    case "terminal.controller.acquire":
      return yield* runtime.acquireController(request.parameters);
    case "terminal.controller.release":
      return yield* runtime.releaseController(request.parameters);
    case "terminal.controller.request":
      return yield* runtime.requestController(request.parameters);
    case "terminal.controller.request.show":
      return yield* runtime.showControllerRequest(request.parameters);
    case "terminal.create":
      return yield* runtime.create(request.parameters);
    case "terminal.input.write":
      return yield* runtime.write(request.parameters);
    case "terminal.session.close":
      return yield* runtime.close(request.parameters);
    case "terminal.session.resize":
      return yield* runtime.resize(request.parameters);
    case "terminal.session.signal":
      return yield* runtime.signal(request.parameters);
  }
});
