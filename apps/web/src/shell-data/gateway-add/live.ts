"use client";

import { useCommand } from "../../host";
import type { GatewayAdd } from "../../preview-shell/gateway-add";

import { createGateway } from "./commands";

/** One gateway add through the page's Node; the view gets the state, never a request of its own. */
export const useLiveGatewayAdd = (): GatewayAdd => {
  const { reset, run, state } = useCommand<string>();
  return {
    add: (ask) => {
      run(createGateway(ask));
    },
    reset,
    state,
  };
};
