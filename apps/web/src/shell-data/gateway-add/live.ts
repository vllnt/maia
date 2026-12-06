"use client";

import { useRef } from "react";

import { useCommand } from "../../host";
import type { GatewayAdd } from "../../preview-shell/gateway-add";

import { createGateway, type UnansweredAdd } from "./commands";

/** One gateway add through the page's Node; the view gets the state, never a request of its own. */
export const useLiveGatewayAdd = (): GatewayAdd => {
  const { reset, run, state } = useCommand<string>();
  const unanswered = useRef<UnansweredAdd | undefined>(undefined);
  return {
    add: (ask) => {
      run(
        createGateway(ask, unanswered.current, (add) => {
          unanswered.current = add;
        }),
      );
    },
    reset,
    state,
  };
};
