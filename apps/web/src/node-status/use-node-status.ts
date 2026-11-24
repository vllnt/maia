"use client";

import { useMemo } from "react";

import { useResource } from "../host";

import {
  type NodeStatusView,
  nodeStatusView,
  readNodeStatus,
} from "./node-status";

/** The Node connection as the shell shows it: the Node's own answer to `node.status`. */
export const useNodeStatus = (): NodeStatusView => {
  const status = useResource(readNodeStatus, "offline");
  return useMemo(() => nodeStatusView(status), [status]);
};
