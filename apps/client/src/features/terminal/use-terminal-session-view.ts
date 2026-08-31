import { useCallback, useEffect, useRef, useState } from "react";

import { createActor } from "xstate";

import {
  terminalSessionMachine,
  type TerminalSessionViewEvent,
  type TerminalSessionViewState,
} from "./terminal-session-machine";

export function useTerminalSessionView() {
  const actor = useRef<ReturnType<typeof createActor> | undefined>(undefined);
  const [status, setStatus] =
    useState<TerminalSessionViewState>("disconnected");
  const send = useCallback((event: TerminalSessionViewEvent) => {
    actor.current?.send(event);
  }, []);

  useEffect(() => {
    const machine = createActor(terminalSessionMachine).start();
    actor.current = machine;
    const subscription = machine.subscribe((snapshot) => {
      setStatus(snapshot.value);
    });
    return () => {
      subscription.unsubscribe();
      machine.stop();
      actor.current = undefined;
    };
  }, []);

  return { send, status };
}
