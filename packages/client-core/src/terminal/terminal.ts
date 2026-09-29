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
import { Effect } from "effect";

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

export class TerminalClientError extends Error {
  readonly _tag = "TerminalClientError";
  readonly operation: string;
  readonly reason: TerminalClientErrorReason;

  constructor(input: {
    readonly message: string;
    readonly operation: string;
    readonly reason: TerminalClientErrorReason;
  }) {
    super(input.message);
    this.name = "TerminalClientError";
    this.operation = input.operation;
    this.reason = input.reason;
  }
}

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

let messageSequence = 0;

const nextMessageId = (operation: TerminalClientOperation): string => {
  messageSequence = (messageSequence + 1) % 1_000_000_000;
  const random = globalThis.crypto?.randomUUID?.().replaceAll("-", "");
  return `desktop_${operation.replaceAll(".", "_")}_${random ?? `${Date.now().toString(36)}_${String(messageSequence)}`}`;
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

const sdkEffect = <TValue>(
  operation: TerminalClientOperation,
  request: (signal: AbortSignal) => Promise<TValue>,
): TerminalEffect<TValue> =>
  Effect.tryPromise({
    catch: (error) =>
      new TerminalClientError({
        message:
          error instanceof Error
            ? error.message
            : "The local Maia node request failed.",
        operation,
        reason: reasonFromError(error),
      }),
    try: request,
  }).pipe(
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

const requestOptions = (
  operation: TerminalClientOperation,
  signal: AbortSignal,
) => ({
  messageId: nextMessageId(operation),
  signal,
});

const makeControllerClientService = (
  client: LocalNodeClient,
): Pick<TerminalClientService, "acquireController" | "releaseController"> => ({
  acquireController: (parameters) =>
    sdkEffect("controller.acquire", (signal) =>
      client.acquireTerminalController(
        parameters,
        requestOptions("controller.acquire", signal),
      ),
    ),
  releaseController: (parameters) =>
    sdkEffect("controller.release", (signal) =>
      client.releaseTerminalController(
        parameters,
        requestOptions("controller.release", signal),
      ),
    ),
});

const makeControllerRequestClientService = (
  client: LocalNodeClient,
): Pick<
  TerminalClientService,
  "requestController" | "showControllerRequest"
> => ({
  requestController: (parameters) =>
    sdkEffect("controller.request", (signal) =>
      client.requestTerminalController(
        parameters,
        requestOptions("controller.request", signal),
      ),
    ),
  showControllerRequest: (parameters) =>
    sdkEffect("controller.request.show", (signal) =>
      client.showTerminalControllerRequest(parameters, {
        ...requestOptions("controller.request.show", signal),
      }),
    ),
});

const makeQueryClientService = (
  client: LocalNodeClient,
): Pick<TerminalClientService, "list" | "listEvents" | "read" | "show"> => ({
  list: (parameters) =>
    sdkEffect("list", (signal) =>
      client.listTerminals(parameters, requestOptions("list", signal)),
    ),
  listEvents: (parameters) =>
    sdkEffect("events.list", (signal) =>
      client.listTerminalEvents(
        parameters,
        requestOptions("events.list", signal),
      ),
    ),
  read: (parameters) =>
    sdkEffect("read", (signal) =>
      client.readTerminal(parameters, requestOptions("read", signal)),
    ),
  show: (parameters) =>
    sdkEffect("show", (signal) =>
      client.showTerminal(parameters, requestOptions("show", signal)),
    ),
});

const makeMutationClientService = (
  client: LocalNodeClient,
): Pick<TerminalClientService, "close" | "create" | "signal"> => ({
  close: (parameters) =>
    sdkEffect("close", (signal) =>
      client.closeTerminal(parameters, requestOptions("close", signal)),
    ),
  create: (parameters) =>
    sdkEffect("create", (signal) =>
      client.createTerminal(parameters, requestOptions("create", signal)),
    ),
  signal: (parameters) =>
    sdkEffect("signal", (signal) =>
      client.signalTerminal(parameters, requestOptions("signal", signal)),
    ),
});

const makeInteractionClientService = (
  client: LocalNodeClient,
): Pick<TerminalClientService, "resize" | "write"> => ({
  resize: (parameters) =>
    sdkEffect("resize", (signal) =>
      client.resizeTerminal(parameters, requestOptions("resize", signal)),
    ),
  write: (parameters) =>
    sdkEffect("input.write", (signal) =>
      client.writeTerminalInput(
        parameters,
        requestOptions("input.write", signal),
      ),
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
