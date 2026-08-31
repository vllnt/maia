import { useCallback, useMemo, useRef, useState } from "react";

import { Effect } from "effect";

import { useTerminalClientService } from "./terminal-client-provider";
import type { TerminalSessionRecoveryReason } from "./terminal-session-recovery";
import {
  createTerminalSessionResources,
  type TerminalSessionResourceRef,
} from "./terminal-session-resources";
import {
  type RunTerminalEffect,
  useTerminalSessionConnection,
} from "./use-terminal-session-connection";
import { useTerminalSessionController } from "./use-terminal-session-controller";
import { useTerminalSessionMutations } from "./use-terminal-session-mutations";
import { useTerminalSessionProjection } from "./use-terminal-session-projection";
import { useTerminalSessionView } from "./use-terminal-session-view";

const useTerminalEffectRunner = (): RunTerminalEffect => {
  return useCallback(
    (effect, signal) => Effect.runPromise(effect, { signal }),
    [],
  );
};

type TerminalSessionInput = {
  readonly enabled: boolean;
  readonly onRecoveryRequired: (reason: TerminalSessionRecoveryReason) => void;
  readonly recovery?: TerminalSessionRecoveryReason;
  readonly terminalId: string;
};

type TerminalOperationInput = Parameters<
  typeof useTerminalSessionController
>[0];
type TerminalProjection = ReturnType<typeof useTerminalSessionProjection>;

const useTerminalOperationInput = (input: {
  readonly onRecoveryRequired: TerminalSessionInput["onRecoveryRequired"];
  readonly projection: TerminalProjection;
  readonly resources: TerminalSessionResourceRef;
  readonly send: TerminalOperationInput["send"];
}): TerminalOperationInput => {
  const run = useTerminalEffectRunner();
  const service = useTerminalClientService();
  const { onRecoveryRequired, projection, resources, send } = input;
  return useMemo(
    () => ({
      onRecoveryRequired,
      resources,
      run,
      send,
      service,
      setDetail: projection.setDetail,
    }),
    [onRecoveryRequired, projection.setDetail, resources, run, send, service],
  );
};

type TerminalConnectionHookInput = {
  readonly controller: ReturnType<typeof useTerminalSessionController>;
  readonly operationInput: TerminalOperationInput;
  readonly projection: TerminalProjection;
  readonly session: TerminalSessionInput;
};

const useTerminalConnectionInput = (
  input: TerminalConnectionHookInput,
  connectionKey: number,
) => {
  const { controller, operationInput, projection, session } = input;
  const { enabled, recovery, terminalId } = session;
  const { clearOutput, setOutput } = projection;
  const connectionInput = useMemo(
    () => ({
      ...operationInput,
      clearOutput,
      connectionKey,
      enabled: enabled && recovery === undefined,
      release: controller.release,
      setOutput,
      terminalId,
    }),
    [
      clearOutput,
      connectionKey,
      controller.release,
      enabled,
      operationInput,
      recovery,
      setOutput,
      terminalId,
    ],
  );
  return connectionInput;
};

const useTerminalConnection = (input: TerminalConnectionHookInput) => {
  const [connectionKey, setConnectionKey] = useState(0);
  const connectionInput = useTerminalConnectionInput(input, connectionKey);
  useTerminalSessionConnection(connectionInput);
  const retryConnection = useCallback(() => {
    setConnectionKey((key) => (key + 1) % 1_000_000_000);
  }, []);
  return retryConnection;
};

export function useTerminalSession(input: TerminalSessionInput) {
  const resources = useRef(createTerminalSessionResources());
  const { send, status } = useTerminalSessionView();
  const projection = useTerminalSessionProjection(input);
  const operationInput = useTerminalOperationInput({
    onRecoveryRequired: input.onRecoveryRequired,
    projection,
    resources,
    send,
  });
  const controller = useTerminalSessionController(operationInput);
  const mutations = useTerminalSessionMutations(operationInput);
  const retryConnection = useTerminalConnection({
    controller,
    operationInput,
    projection,
    session: input,
  });
  return {
    ...controller,
    ...mutations,
    ...projection,
    inputEnabled: status === "controlled" && input.recovery === undefined,
    recovery: input.recovery,
    retryConnection,
    status,
  };
}

export { type TerminalOutputBatch } from "./terminal-session-output";
