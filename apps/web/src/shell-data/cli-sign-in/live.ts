"use client";

import { useCommand } from "../../host";
import type { CliLogin, CliSignIn } from "../../preview-shell/cli-sign-in";

import { startCliSignIn } from "./commands";

/** One account sign-in through the page's Node; the view gets the state, never a request of its own. */
export const useLiveCliSignIn = (): CliSignIn => {
  const { reset, run, state } = useCommand<CliLogin>();
  return {
    reset,
    start: (ask) => {
      run(startCliSignIn(ask));
    },
    state,
  };
};
