"use client";

import { useRef } from "react";

import { type HostPage, useCommand } from "../../host";
import type {
  GatewayAdd,
  GatewayAddHook,
} from "../../preview-shell/gateway-add";

import { createGateway, type UnansweredAdd } from "./commands";

/** One gateway add through the page's Node; the view gets the state, never a request of its own. */
const useLiveGatewayAdd = (): GatewayAdd => {
  const { reset, run, state } = useCommand<string>();
  const unanswered = useRef<UnansweredAdd | undefined>(undefined);
  return {
    add: (ask, apiKey) => {
      run(
        createGateway(
          ask,
          {
            ...(unanswered.current === undefined
              ? {}
              : { held: unanswered.current }),
            remember: (add) => {
              unanswered.current = add;
            },
          },
          apiKey,
        ),
      );
    },
    reset,
    state,
  };
};

/** The same add, on a page that may take the key itself (`HostPage.secretEntry`, D-356). */
const useLiveGatewayKeyAdd = (): GatewayAdd => ({
  ...useLiveGatewayAdd(),
  takesKey: true,
});

/**
 * The live add for a page: one that takes the key where the shell hides it
 * in its own sheet, one by the key's variable elsewhere, and none without a
 * page.
 */
export const liveGatewayAddOf = (
  page?: HostPage,
): GatewayAddHook | undefined => {
  if (page === undefined) return undefined;
  return page.secretEntry === true ? useLiveGatewayKeyAdd : useLiveGatewayAdd;
};
