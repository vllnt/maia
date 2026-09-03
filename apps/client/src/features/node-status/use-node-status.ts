import { type Dispatch, type SetStateAction, useEffect, useState } from "react";

import type {
  NodeStatusPlatform,
  NodeStatusSnapshot,
} from "@maiaos/client-core/node-status";
import { Effect } from "effect";

import { useNodeStatusClient } from "./node-status-client-provider";

export type NodeStatusViewState =
  | { readonly snapshot: NodeStatusSnapshot; readonly state: "ready" }
  | { readonly state: "checking" }
  | { readonly state: "unavailable" };

type SetNodeStatus = Dispatch<SetStateAction<NodeStatusViewState>>;

const observeNodeStatus = (
  platform: NodeStatusPlatform,
  setStatus: SetNodeStatus,
): (() => void) => {
  const controller = new AbortController();
  let active = true;
  void Effect.runPromise(platform.service.read(), {
    signal: controller.signal,
  }).then(
    (snapshot) => {
      if (active) setStatus({ snapshot, state: "ready" });
    },
    () => {
      if (active) setStatus({ state: "unavailable" });
    },
  );
  return () => {
    active = false;
    controller.abort();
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
