import type { NodeStatusViewState } from "./use-node-status";

type NodeStatusIndicatorModel = {
  readonly detail: string;
  readonly label: string;
  readonly positive: boolean;
};

const humanize = (value: string): string => {
  const words = value.replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

/** The local Node's status as one word, and its profile. */
export const nodeStatusIndicatorModel = (
  status: NodeStatusViewState,
): NodeStatusIndicatorModel => {
  if (status.state === "checking")
    return { detail: "", label: "Checking…", positive: false };
  if (status.state === "unavailable")
    return { detail: "", label: "Not reachable", positive: false };
  const { snapshot } = status;
  const ready = snapshot.lifecycle === "ready";
  const healthy = ready && snapshot.processResources.pressure === "healthy";
  let label = humanize(snapshot.lifecycle);
  if (healthy) label = "Running";
  else if (ready) label = humanize(snapshot.processResources.pressure);
  return {
    detail: `Profile ${snapshot.profile}`,
    label,
    positive: healthy,
  };
};
