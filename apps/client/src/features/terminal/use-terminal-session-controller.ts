import { useCallback } from "react";

import { DateTime, Effect, Option } from "effect";

import type {
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerLease,
  LiveTerminalControllerRequestShowResult,
  LiveTerminalSession,
  TerminalClientService,
} from "./terminal-client-port";
import { projectTerminalOperatorError } from "./terminal-error-projection";
import {
  terminalCommandId,
  terminalControllerParameters,
  terminalErrorReason,
  terminalResultAcknowledged,
} from "./terminal-session-command";
import type { TerminalSessionViewEvent } from "./terminal-session-machine";
import { acquiredTerminalRevision } from "./terminal-session-projection";
import {
  fenceTerminalSession,
  type TerminalSessionRecoveryReason,
} from "./terminal-session-recovery";
import {
  isCurrentTerminalGeneration,
  serializeTerminalMutation,
  type TerminalSessionResourceRef,
} from "./terminal-session-resources";
import type { RunTerminalEffect } from "./use-terminal-session-connection";

const controllerLeaseMs = 30_000;
type ControllerRequest =
  LiveTerminalControllerRequestShowResult["controllerRequest"];

type ControllerInput = {
  readonly onRecoveryRequired: (reason: TerminalSessionRecoveryReason) => void;
  readonly resources: TerminalSessionResourceRef;
  readonly run: RunTerminalEffect;
  readonly send: (event: TerminalSessionViewEvent) => void;
  readonly service: TerminalClientService;
  readonly setDetail: (detail: string) => void;
};

const currentSession = (
  input: ControllerInput,
):
  | undefined
  | {
      readonly generation: number;
      readonly session: LiveTerminalSession;
      readonly signal: AbortSignal;
    } => {
  const { abort, generation, session } = input.resources.current;
  return abort === undefined || session === undefined
    ? undefined
    : { generation, session, signal: abort.signal };
};

type CurrentControllerSession = NonNullable<ReturnType<typeof currentSession>>;

const isCurrentControllerSession = (
  input: ControllerInput,
  current: CurrentControllerSession,
): boolean =>
  isCurrentTerminalGeneration(
    input.resources.current,
    current.generation,
    current.signal,
  );

const waitForControllerRequest = (
  initial: ControllerRequest,
  session: LiveTerminalSession,
  service: TerminalClientService,
) => {
  let request = initial;
  return Effect.whileLoop({
    body: () =>
      Effect.sleep(250).pipe(
        Effect.andThen(
          service.showControllerRequest({
            controllerRequestId: request.id,
            terminalGeneration: session.generation,
            terminalId: session.id,
          }),
        ),
      ),
    step: (shown) => {
      request = shown.controllerRequest;
    },
    while: () => request.state === "pending",
  }).pipe(Effect.flatMap(() => Effect.sync(() => request)));
};

const requestController = async (
  input: ControllerInput,
  current: CurrentControllerSession,
): Promise<ControllerRequest | undefined> => {
  const requested = await input.run(
    beginControllerRequest(input.service, current),
    current.signal,
  );
  if (!isCurrentControllerSession(input, current)) return;
  if (
    !terminalResultAcknowledged(requested) ||
    !("controllerRequest" in requested)
  ) {
    fenceTerminalSession(
      input,
      "mutation-outcome-unknown",
      "Controller request outcome is unknown; it will not be replayed.",
    );
    return;
  }
  return input.run(
    waitForControllerRequest(
      requested.controllerRequest,
      current.session,
      input.service,
    ),
    current.signal,
  );
};

const beginControllerRequest = (
  service: TerminalClientService,
  current: CurrentControllerSession,
) =>
  service.requestController({
    commandId: terminalCommandId("control_request"),
    requestedLeaseDurationMs: controllerLeaseMs,
    terminalGeneration: current.session.generation,
    terminalId: current.session.id,
  });

const acquireControllerEffect = (
  input: ControllerInput,
  current: CurrentControllerSession,
  request: Extract<ControllerRequest, { readonly state: "ready" }>,
) =>
  input.service.acquireController({
    commandId: terminalCommandId("control_acquire"),
    controllerRequestId: request.id,
    expectedTerminalRevision:
      input.resources.current.terminalRevision ?? current.session.revision,
    terminalGeneration: current.session.generation,
    terminalId: current.session.id,
  });

const commitControllerAcquisition = (
  input: ControllerInput,
  current: CurrentControllerSession,
  acquired: LiveTerminalControllerAcquireResult,
): void => {
  if (!isCurrentControllerSession(input, current)) return;
  const revision = acquiredTerminalRevision(acquired);
  if (
    !terminalResultAcknowledged(acquired) ||
    !("lease" in acquired) ||
    revision === undefined
  ) {
    fenceTerminalSession(
      input,
      "mutation-outcome-unknown",
      "Controller acquisition omitted an acknowledged revision; input stays fenced.",
    );
    return;
  }
  input.resources.current.controller = acquired.lease;
  input.resources.current.terminalRevision = revision;
  input.resources.current.inputSequence = 0;
  input.send({ type: "controlReady" });
  input.setDetail("Input control acquired for this bounded lease.");
};

const acquireController = async (
  input: ControllerInput,
  current: CurrentControllerSession,
  request: Extract<ControllerRequest, { readonly state: "ready" }>,
): Promise<void> => {
  const acquired = await input.run(
    acquireControllerEffect(input, current, request),
    current.signal,
  );
  commitControllerAcquisition(input, current, acquired);
  if (
    "lease" in acquired &&
    input.resources.current.controller?.id === acquired.lease.id
  ) {
    void input
      .run(
        watchControllerLeaseExpiry(input, current, acquired.lease),
        current.signal,
      )
      .catch(() => false);
  }
};

// Expo Metro's WebKit bundle cannot execute Effect.fn's traced parent-span
// wrapper reliably. This renderer timer retains Effect interruption and Clock
// semantics through the installed untraced variant.
const watchControllerLeaseExpiry = Effect.fnUntraced(function* (
  input: ControllerInput,
  current: CurrentControllerSession,
  lease: LiveTerminalControllerLease,
) {
  const expiresAt = Option.getOrUndefined(DateTime.make(lease.expiresAt));
  if (expiresAt === undefined) return;
  const now = yield* DateTime.now;
  yield* Effect.sleep(
    Math.max(
      0,
      DateTime.toEpochMillis(expiresAt) - DateTime.toEpochMillis(now),
    ),
  );
  yield* Effect.sync(() => {
    if (
      !isCurrentControllerSession(input, current) ||
      input.resources.current.controller?.id !== lease.id
    )
      return;
    input.resources.current.controller = undefined;
    input.send({ type: "releaseControl" });
    input.setDetail(
      "Input control lease expired. Request control again to keep typing.",
    );
  });
});

const handleControllerRequest = async (
  input: ControllerInput,
  current: CurrentControllerSession,
): Promise<void> => {
  const request = await requestController(input, current);
  if (request === undefined || !isCurrentControllerSession(input, current))
    return;
  if (request.state !== "ready") {
    input.send({ type: "controlDenied" });
    input.setDetail(
      request.state === "denied"
        ? "Input control was denied by the Maia node."
        : "Input control request expired.",
    );
    return;
  }
  await acquireController(input, current, request);
};

const takeTerminalControl = async (input: ControllerInput): Promise<void> => {
  const current = currentSession(input);
  if (current === undefined) return;
  input.send({ type: "controllerRequested" });
  input.setDetail("Waiting for node-owned input control…");
  try {
    await handleControllerRequest(input, current);
  } catch (error) {
    if (
      !isCurrentTerminalGeneration(
        input.resources.current,
        current.generation,
        current.signal,
      )
    )
      return;
    const detail = projectTerminalOperatorError(error, "controller");
    if (terminalErrorReason(error) === "outcome_unknown") {
      fenceTerminalSession(input, "mutation-outcome-unknown", detail);
    } else {
      input.send({ type: "goOffline" });
      input.setDetail(detail);
    }
  }
};

const releasableController = (input: ControllerInput) => {
  const resources = input.resources.current;
  const lease = resources.controller;
  const session = resources.session;
  const revision = resources.terminalRevision ?? session?.revision;
  const generation = resources.generation;
  resources.controller = undefined;
  return lease?.state === "active" &&
    session !== undefined &&
    revision !== undefined
    ? { generation, lease, resources, revision, session }
    : undefined;
};

const releaseControllerEffect = (
  release: NonNullable<ReturnType<typeof releasableController>>,
  service: TerminalClientService,
) =>
  serializeTerminalMutation(release.resources, () =>
    service.releaseController({
      commandId: terminalCommandId("release"),
      controller: terminalControllerParameters(release.lease),
      expectedTerminalRevision: release.revision,
      terminalId: release.session.id,
    }),
  );

const fenceUnknownControllerRelease = (input: ControllerInput): void => {
  fenceTerminalSession(
    input,
    "mutation-outcome-unknown",
    "Controller release outcome is unknown; mutation authority remains fenced.",
  );
};

const commitControllerRelease = (
  input: ControllerInput,
  release: NonNullable<ReturnType<typeof releasableController>>,
  result: Parameters<typeof terminalResultAcknowledged>[0],
): void => {
  if (release.resources.generation !== release.generation) return;
  if (!terminalResultAcknowledged(result)) {
    fenceUnknownControllerRelease(input);
    return;
  }
  input.setDetail("Input control released. Terminal remains observable.");
};

const handleControllerReleaseFailure = (
  input: ControllerInput,
  release: NonNullable<ReturnType<typeof releasableController>>,
  error: unknown,
): void => {
  if (release.resources.generation !== release.generation) return;
  if (terminalErrorReason(error) === "outcome_unknown") {
    fenceUnknownControllerRelease(input);
    return;
  }
  input.send({ type: "goOffline" });
  input.setDetail(projectTerminalOperatorError(error, "controller"));
};

const releaseTerminalControl = async (
  input: ControllerInput,
): Promise<void> => {
  const release = releasableController(input);
  if (release === undefined) return;
  input.send({ type: "releaseControl" });
  input.setDetail("Releasing node-owned input control…");
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => {
    controller.abort();
  }, 2000);
  try {
    const result = await input.run(
      releaseControllerEffect(release, input.service),
      controller.signal,
    );
    commitControllerRelease(input, release, result);
  } catch (error) {
    handleControllerReleaseFailure(input, release, error);
  } finally {
    globalThis.clearTimeout(timeout);
  }
};

export function useTerminalSessionController(input: ControllerInput) {
  const release = useCallback(() => releaseTerminalControl(input), [input]);
  const takeControl = useCallback(() => takeTerminalControl(input), [input]);
  return { release, takeControl };
}
