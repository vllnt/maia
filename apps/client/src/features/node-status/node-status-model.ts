import type { NodeStatusViewState } from "./use-node-status";

export type NodeStatusIndicatorModel = {
  readonly detail: string;
  readonly label: string;
  readonly positive: boolean;
};

const humanize = (value: string): string => value.replaceAll("_", " ");

export const nodeStatusIndicatorModel = (
  status: NodeStatusViewState,
): NodeStatusIndicatorModel => {
  if (status.state === "checking")
    return {
      detail: "Reading one bounded point-in-time status projection.",
      label: "Checking node",
      positive: false,
    };
  if (status.state === "unavailable")
    return {
      detail: "No authenticated local node status is available.",
      label: "Node unavailable",
      positive: false,
    };
  const { snapshot } = status;
  const healthy =
    snapshot.lifecycle === "ready" &&
    snapshot.processResources.pressure === "healthy";
  let label = `Node ${snapshot.lifecycle}`;
  if (healthy) label = "Node ready";
  else if (snapshot.lifecycle === "ready")
    label = `Node ${humanize(snapshot.processResources.pressure)}`;
  return {
    detail: `Profile ${snapshot.profile}; lifecycle ${snapshot.lifecycle}; process pressure ${humanize(snapshot.processResources.pressure)}.`,
    label,
    positive: healthy,
  };
};
