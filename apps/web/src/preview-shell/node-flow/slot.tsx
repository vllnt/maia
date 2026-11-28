"use client";

import { createContext, Fragment, type ReactNode, use, useState } from "react";

import type { FlowControls, FlowState } from "../skills";

/**
 * One preview → confirm → receipt change whose request the person names
 * when they ask: `ask` sends the request for a preview, the dialog repeats
 * the Node's preview, and the receipt line comes from the Node's answer.
 */
export type ChangeFlow<TRequest> = FlowControls & {
  readonly ask: (request: TRequest) => void;
};

/** A hook that runs one change flow; the live shell passes the one that talks to the Node. */
export type ChangeHook<TRequest> = () => ChangeFlow<TRequest>;

const IDLE: FlowState = { step: "idle" };

/**
 * A slot for a change the views ask for and the live shell carries out, so a
 * view holds a flow and never a request of its own. Outside the live shell,
 * asking says there is no Node to ask, and nothing reads as changed.
 */
export const changeSlot = <TRequest,>(offline: string) => {
  const Context = createContext<ChangeHook<TRequest> | undefined>(undefined);
  const useOffline = (): ChangeFlow<TRequest> => {
    const [state, setState] = useState<FlowState>(IDLE);
    const fail = () => {
      setState({ step: "failed", text: offline });
    };
    return {
      ask: fail,
      onAsk: fail,
      onCancel: () => {
        setState(IDLE);
      },
      onConfirm: () => {
        setState(IDLE);
      },
      state,
    };
  };
  /** Without `hook`, the views below get the offline flow: the tree keeps its shape either way. */
  const Provider = ({
    children,
    hook,
  }: {
    readonly children: ReactNode;
    readonly hook?: ChangeHook<TRequest>;
  }) => <Context value={hook}>{children}</Context>;
  /** The nearest provider's flow; the offline one outside the live shell. */
  const useChange = (): ChangeFlow<TRequest> => {
    const hook = use(Context) ?? useOffline;
    return hook();
  };
  /**
   * Mounts its children again when the live flow arrives. A view that can
   * show before the page connects (a form opened by its address) wraps
   * itself in it: swapping the offline hook for the live one inside one
   * mounted component breaks React's order of hooks.
   */
  const Mount = ({ children }: { readonly children: ReactNode }) => (
    <Fragment key={use(Context) === undefined ? "offline" : "live"}>
      {children}
    </Fragment>
  );
  return { Mount, Provider, useChange };
};
