import { useCallback, useEffect, useRef, useState } from "react";

import { runEffectSync } from "../../../platform/runtime";

import {
  initialTerminalSessionViewState,
  makeTerminalSessionLifecycle,
  type TerminalSessionLifecycle,
  type TerminalSessionViewEvent,
  type TerminalSessionViewState,
} from "./machine";

/** Projects one mounted terminal view lifecycle into React state. */
export function useTerminalSessionView() {
  const lifecycle = useRef<TerminalSessionLifecycle | undefined>(undefined);
  const [status, setStatus] = useState<TerminalSessionViewState>(
    initialTerminalSessionViewState,
  );
  const send = useCallback((event: TerminalSessionViewEvent) => {
    const current = lifecycle.current;
    if (current !== undefined) setStatus(runEffectSync(current.send(event)));
  }, []);

  useEffect(() => {
    lifecycle.current = runEffectSync(makeTerminalSessionLifecycle);
    return () => {
      lifecycle.current = undefined;
    };
  }, []);

  return { send, status };
}
