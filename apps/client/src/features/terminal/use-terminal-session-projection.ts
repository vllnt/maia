import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useState,
} from "react";

import type { TerminalOutputBatch } from "./terminal-session-output";

type TaggedProjection = {
  readonly detail?: string;
  readonly output?: TerminalOutputBatch;
  readonly terminalId: string;
};

const withDetail = (terminalId: string, detail: string) =>
  function updateDetail(
    current: TaggedProjection | undefined,
  ): TaggedProjection {
    return {
      detail,
      output: current?.terminalId === terminalId ? current.output : undefined,
      terminalId,
    };
  };

const withOutput = (terminalId: string, output: TerminalOutputBatch) =>
  function updateOutput(
    current: TaggedProjection | undefined,
  ): TaggedProjection {
    return {
      detail: current?.terminalId === terminalId ? current.detail : undefined,
      output,
      terminalId,
    };
  };

const withoutOutput = (terminalId: string, deliveryId?: number) =>
  function clearOutput(
    current: TaggedProjection | undefined,
  ): TaggedProjection | undefined {
    if (current?.terminalId !== terminalId) return current;
    if (deliveryId !== undefined && current.output?.deliveryId !== deliveryId) {
      return current;
    }
    return { detail: current.detail, terminalId };
  };

const initialDetail = (enabled: boolean): string =>
  enabled
    ? "Connecting to the authenticated local Maia node…"
    : "Detached from the local Maia node.";

const useTerminalProjectionSetters = (
  terminalId: string,
  setProjection: Dispatch<SetStateAction<TaggedProjection | undefined>>,
) => {
  const setDetail = useCallback(
    (detail: string) => {
      setProjection(withDetail(terminalId, detail));
    },
    [setProjection, terminalId],
  );
  const setOutput = useCallback(
    (output: TerminalOutputBatch) => {
      setProjection(withOutput(terminalId, output));
    },
    [setProjection, terminalId],
  );
  const clearOutput = useCallback(
    (deliveryId?: number) => {
      setProjection(withoutOutput(terminalId, deliveryId));
    },
    [setProjection, terminalId],
  );
  return { clearOutput, setDetail, setOutput };
};

export function useTerminalSessionProjection(input: {
  readonly enabled: boolean;
  readonly terminalId: string;
}) {
  const [projection, setProjection] = useState<TaggedProjection>();
  const { clearOutput, setDetail, setOutput } = useTerminalProjectionSetters(
    input.terminalId,
    setProjection,
  );
  const current =
    projection?.terminalId === input.terminalId ? projection : undefined;
  return {
    clearOutput,
    detail: current?.detail ?? initialDetail(input.enabled),
    output: current?.output,
    setDetail,
    setOutput,
  };
}
