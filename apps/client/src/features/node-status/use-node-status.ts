import { type Dispatch, type SetStateAction, useEffect, useState } from "react";

import type {
  NodeStatusPlatform,
  NodeStatusSnapshot,
} from "@maiaos/client-core/node-status";
import { Effect } from "effect";

import { launchEffect } from "../../platform/runtime";

import { useNodeStatusClient } from "./client-provider";

export type NodeStatusViewState =
  | { readonly snapshot: NodeStatusSnapshot; readonly state: "ready" }
  | { readonly state: "checking" }
  | { readonly state: "unavailable" };

type SetNodeStatus = Dispatch<SetStateAction<NodeStatusViewState>>;

const observeNodeStatus = (
  platform: NodeStatusPlatform,
  setStatus: SetNodeStatus,
): (() => void) => {
  let active = true;
  const interrupt = launchEffect(
    platform.service.read().pipe(
      Effect.matchCause({
        onFailure: () => {
          if (active) setStatus({ state: "unavailable" });
        },
        onSuccess: (snapshot) => {
          if (active) setStatus({ snapshot, state: "ready" });
        },
      }),
    ),
  );
  return () => {
    active = false;
    interrupt();
  };
};

export const useNodeStatus = (): NodeStatusViewState => {
  const platform = useNodeStatusClient();
  const [status, setStatus] = useState<NodeStatusViewState>({
    state: "checking",
  });
  useEffect(
    () =>
      platform.availability === "desktop-local"
        ? observeNodeStatus(platform, setStatus)
        : undefined,
    [platform],
  );
  return platform.availability === "desktop-local"
    ? status
    : { state: "unavailable" };
};
