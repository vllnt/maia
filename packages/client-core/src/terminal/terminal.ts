import {
  type LiveTerminalCloseParameters,
  type LiveTerminalCloseResult,
  type LiveTerminalControllerAcquireParameters,
  type LiveTerminalControllerAcquireResult,
  type LiveTerminalControllerReleaseParameters,
  type LiveTerminalControllerReleaseResult,
  type LiveTerminalControllerRequestParameters,
  type LiveTerminalControllerRequestResult,
  type LiveTerminalControllerRequestShowParameters,
  type LiveTerminalControllerRequestShowResult,
  type LiveTerminalResizeParameters,
  type LiveTerminalResizeResult,
  type LiveTerminalSession,
  type LiveTerminalSignalParameters,
  type LiveTerminalSignalResult,
  type LiveTerminalWriteParameters,
  type LiveTerminalWriteResult,
  type LocalNodeClient,
  MaiaClientError,
  type TerminalCreateParameters,
  type TerminalCreateResult,
  type TerminalEventsListParameters,
  type TerminalEventsListResult,
  type TerminalListParameters,
  type TerminalListResult,
  type TerminalReadParameters,
  type TerminalReadResult,
  type TerminalShowParameters,
  type TerminalShowResult,
} from "@maiaos/sdk";
import { Data, Effect } from "effect";

import { nextCompactId } from "../id-generator/index.js";

export type {
  LiveTerminalCloseParameters,
  LiveTerminalCloseResult,
  LiveTerminalControllerAcquireParameters,
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerLease,
  LiveTerminalControllerReleaseParameters,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRequestParameters,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowParameters,
  LiveTerminalControllerRequestShowResult,
  LiveTerminalResizeParameters,
  LiveTerminalResizeResult,
  LiveTerminalSession,
  LiveTerminalSignalParameters,
  LiveTerminalSignalResult,
  LiveTerminalWriteParameters,
  LiveTerminalWriteResult,
  LocalNodeClient,
  TerminalChunk,
  TerminalCreateParameters,
  TerminalCreateResult,
  TerminalEvent,
  TerminalEventsListParameters,
  TerminalEventsListResult,
  TerminalListParameters,
  TerminalListResult,
  TerminalReadParameters,
  TerminalReadResult,
  TerminalShowParameters,
  TerminalShowResult,
} from "@maiaos/sdk";
export {
  MaiaClientError,
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_INPUT_SEQUENCE,
  MAX_TERMINAL_ROWS,
  MIN_TERMINAL_COLUMNS,
  MIN_TERMINAL_ROWS,
} from "@maiaos/sdk";

export type TerminalClientOperation =
  | "close"
  | "controller.acquire"
  | "controller.release"
  | "controller.request"
  | "controller.request.show"
  | "create"
  | "events.list"
  | "input.write"
  | "list"
  | "read"
  | "resize"
  | "show"
  | "signal";

type TerminalClientErrorReason =
  | "bounds_exceeded"
  | "cancelled"
  | "denied"
  | "offline"
  | "outcome_unknown"
  | "protocol_rejected"
  | "stale"
  | "timed_out";

export class TerminalClientError extends Data.TaggedError(
  "TerminalClientError",
)<{
  readonly message: string;
  readonly operation: string;
  readonly reason: TerminalClientErrorReason;
}> {}

type TerminalEffect<TValue> = Effect.Effect<TValue, TerminalClientError>;

export type TerminalClientService = {
  readonly acquireController: (
    parameters: LiveTerminalControllerAcquireParameters,
  ) => TerminalEffect<LiveTerminalControllerAcquireResult>;
  readonly close: (
    parameters: LiveTerminalCloseParameters,
  ) => TerminalEffect<LiveTerminalCloseResult>;
  readonly create: (
    parameters: TerminalCreateParameters,
  ) => TerminalEffect<TerminalCreateResult>;
  readonly list: (
    parameters: TerminalListParameters,
  ) => TerminalEffect<TerminalListResult>;
  readonly listEvents: (
    parameters: TerminalEventsListParameters,
  ) => TerminalEffect<TerminalEventsListResult>;
  readonly read: (
    parameters: TerminalReadParameters,
  ) => TerminalEffect<TerminalReadResult>;
  readonly releaseController: (
    parameters: LiveTerminalControllerReleaseParameters,
  ) => TerminalEffect<LiveTerminalControllerReleaseResult>;
  readonly requestController: (
    parameters: LiveTerminalControllerRequestParameters,
  ) => TerminalEffect<LiveTerminalControllerRequestResult>;
  readonly resize: (
    parameters: LiveTerminalResizeParameters,
  ) => TerminalEffect<LiveTerminalResizeResult>;
  readonly show: (
    parameters: TerminalShowParameters,
  ) => TerminalEffect<TerminalShowResult>;
  readonly showControllerRequest: (
    parameters: LiveTerminalControllerRequestShowParameters,
  ) => TerminalEffect<LiveTerminalControllerRequestShowResult>;
  readonly signal: (
    parameters: LiveTerminalSignalParameters,
  ) => TerminalEffect<LiveTerminalSignalResult>;
  readonly write: (
    parameters: LiveTerminalWriteParameters,
  ) => TerminalEffect<LiveTerminalWriteResult>;
};

const reasonFromError = (error: unknown): TerminalClientError["reason"] => {
  if (error instanceof MaiaClientError) {
    const nestedReason =
      error.cause !== null && typeof error.cause === "object"
        ? Reflect.get(error.cause, "reason")
        : undefined;
    // The native bridge knows whether cancellation reached it before or after
    // IPC dispatch. Preserve its stronger post-dispatch outcome even though
    // the public SDK also observes the now-aborted signal.
    if (nestedReason === "outcome_unknown") return "outcome_unknown";
    if (nestedReason === "bounds_exceeded" || nestedReason === "saturated")
      return "bounds_exceeded";
    if (nestedReason === "deadline_before_dispatch") return "timed_out";
    if (nestedReason === "cancelled_before_dispatch") return "cancelled";
    if (
      nestedReason === "credential_invalid" ||
      nestedReason === "discovery_invalid" ||
      nestedReason === "endpoint_invalid" ||
      nestedReason === "platform_unsupported" ||
      nestedReason === "request_denied"
    )
      return "denied";
    if (nestedReason === "response_invalid") return "protocol_rejected";
    if (error.code === "cancelled") return "cancelled";
    if (error.code === "invalid_request" || error.code === "invalid_response")
      return "protocol_rejected";
  }
  return "offline";
};

const mutationOperations = new Set<TerminalClientOperation>([
  "close",
  "controller.acquire",
  "controller.release",
  "controller.request",
  "create",
  "input.write",
  "resize",
  "signal",
]);

export const timeoutReasonForTerminalOperation = (
  operation: TerminalClientOperation,
): TerminalClientError["reason"] =>
  mutationOperations.has(operation) ? "outcome_unknown" : "timed_out";

const terminalAttachPageSize = 100;
const maximumTerminalAttachPages = 4;

type LatestTerminalScanInput = {
  readonly afterCursor: string;
  readonly latest?: LiveTerminalSession;
  readonly page: number;
  readonly service: TerminalClientService;
  readonly workspaceId: string;
};

const latestLiveTerminal = (
  previous: LiveTerminalSession | undefined,
  items: TerminalListResult["items"],
): LiveTerminalSession | undefined =>
  items.reduce<LiveTerminalSession | undefined>(
    (latest, terminal) =>
      terminal.state === "unavailable" ? latest : terminal,
    previous,
  );

const scanLatestTerminalPage = (
  input: LatestTerminalScanInput,
): TerminalEffect<LiveTerminalSession | undefined> =>
  Effect.gen(function* scanLatestTerminalPageEffect() {
    const result = yield* input.service.list({
      afterCursor: input.afterCursor,
      limit: terminalAttachPageSize,
      workspaceId: input.workspaceId,
    });
    const latest = latestLiveTerminal(input.latest, result.items);
    if (result.nextCursor === undefined) return latest;
    if (input.page + 1 >= maximumTerminalAttachPages)
      return yield* Effect.fail(
        new TerminalClientError({
          message:
            "The terminal attach scan exceeded its 400-terminal bound; use an exact terminal ID.",
          operation: "list",
          reason: "bounds_exceeded",
        }),
      );
    return yield* scanLatestTerminalPage({
      afterCursor: result.nextCursor,
      latest,
      page: input.page + 1,
      service: input.service,
      workspaceId: input.workspaceId,
    });
  });

export const scanLatestTerminal = (
  service: TerminalClientService,
  input: { readonly workspaceId: string },
): TerminalEffect<LiveTerminalSession | undefined> =>
  scanLatestTerminalPage({
    afterCursor: "0",
    page: 0,
    service,
    workspaceId: input.workspaceId,
  });

type RequestOptions = {
  readonly messageId: string;
  readonly signal: AbortSignal;
};

const requestError = (
  operation: TerminalClientOperation,
  error: unknown,
): TerminalClientError =>
  new TerminalClientError({
    message:
      error instanceof Error
        ? error.message
        : "The local Maia node request failed.",
    operation,
    reason: reasonFromError(error),
  });

const sdkEffect = <TValue>(
  operation: TerminalClientOperation,
  request: (options: RequestOptions) => Promise<TValue>,
): TerminalEffect<TValue> =>
  nextCompactId(`desktop_${operation.replaceAll(".", "_")}`).pipe(
    Effect.flatMap((messageId) =>
      Effect.tryPromise({
        catch: (error) => requestError(operation, error),
        try: (signal) => request({ messageId, signal }),
      }),
    ),
    Effect.timeoutOrElse({
      duration: 5500,
      orElse: () =>
        Effect.fail(
          new TerminalClientError({
            message: mutationOperations.has(operation)
              ? "The terminal mutation deadline expired after dispatch may have occurred; its outcome is unknown and it will not be replayed."
              : "The local Maia node request exceeded its deadline before a result was available.",
            operation,
            reason: timeoutReasonForTerminalOperation(operation),
          }),
        ),
    }),
  );

const makeControllerClientService = (
  client: LocalNodeClient,
): Pick<TerminalClientService, "acquireController" | "releaseController"> => ({
  acquireController: (parameters) =>
    sdkEffect("controller.acquire", (options) =>
      client.acquireTerminalController(parameters, options),
    ),
  releaseController: (parameters) =>
    sdkEffect("controller.release", (options) =>
      client.releaseTerminalController(parameters, options),
    ),
});

const makeControllerRequestClientService = (
  client: LocalNodeClient,
): Pick<
  TerminalClientService,
  "requestController" | "showControllerRequest"
> => ({
  requestController: (parameters) =>
    sdkEffect("controller.request", (options) =>
      client.requestTerminalController(parameters, options),
    ),
  showControllerRequest: (parameters) =>
    sdkEffect("controller.request.show", (options) =>
      client.showTerminalControllerRequest(parameters, options),
    ),
});

const makeQueryClientService = (
  client: LocalNodeClient,
): Pick<TerminalClientService, "list" | "listEvents" | "read" | "show"> => ({
  list: (parameters) =>
    sdkEffect("list", (options) => client.listTerminals(parameters, options)),
  listEvents: (parameters) =>
    sdkEffect("events.list", (options) =>
      client.listTerminalEvents(parameters, options),
    ),
  read: (parameters) =>
    sdkEffect("read", (options) => client.readTerminal(parameters, options)),
  show: (parameters) =>
    sdkEffect("show", (options) => client.showTerminal(parameters, options)),
});

const makeMutationClientService = (
  client: LocalNodeClient,
): Pick<TerminalClientService, "close" | "create" | "signal"> => ({
  close: (parameters) =>
    sdkEffect("close", (options) => client.closeTerminal(parameters, options)),
  create: (parameters) =>
    sdkEffect("create", (options) =>
      client.createTerminal(parameters, options),
    ),
  signal: (parameters) =>
    sdkEffect("signal", (options) =>
      client.signalTerminal(parameters, options),
    ),
});

const makeInteractionClientService = (
  client: LocalNodeClient,
): Pick<TerminalClientService, "resize" | "write"> => ({
  resize: (parameters) =>
    sdkEffect("resize", (options) =>
      client.resizeTerminal(parameters, options),
    ),
  write: (parameters) =>
    sdkEffect("input.write", (options) =>
      client.writeTerminalInput(parameters, options),
    ),
});

export const makeTerminalClientService = (
  client: LocalNodeClient,
): TerminalClientService => ({
  ...makeControllerClientService(client),
  ...makeControllerRequestClientService(client),
  ...makeInteractionClientService(client),
  ...makeMutationClientService(client),
  ...makeQueryClientService(client),
});
