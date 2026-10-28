import type { LocalNodeStatusResult } from "@maiaos/sdk";

export type CliStatusResult = {
  readonly command: "status";
  readonly node: LocalNodeStatusResult;
};

const processResourceNextStep = (
  nextStep: LocalNodeStatusResult["processResources"]["nextStep"],
): string => {
  switch (nextStep) {
    case "close_idle_terminal":
      return "close an idle Maia terminal, then retry";
    case "inspect_cleanup_unknown":
      return "inspect cleanup-unknown terminals and processes before restart";
    case "inspect_observed_pressure":
      return "inspect per-tree pressure warnings; termination stays disabled";
    case "none":
      return "none";
    case "run_node_in_delegated_cgroup":
      return "restart the Node in a cgroup delegated to its user: a systemd user unit with Delegate=yes and DelegateSubgroup=node, or systemd-run --user -p Delegate=yes -p DelegateSubgroup=node";
    case "verify_native_host":
      return "verify the native process host";
  }
};

const OBSERVED_METRICS = [
  ["cpu-ms", "cpuTimeMilliseconds"],
  ["rss-bytes", "rssBytes"],
  ["peak-rss-bytes", "observedPeakRssBytes"],
  ["processes", "processCount"],
  ["fds", "fileDescriptorCount"],
  ["io-read-bytes", "ioReadBytes"],
  ["io-write-bytes", "ioWriteBytes"],
] as const;

/** A budgeted metric's peak, unmeasured trees (they can raise pressure) and warnings. */
const formatMetric = (
  label: string,
  metric: LocalNodeStatusResult["processResources"]["observations"]["rssBytes"],
  trees: number,
): string[] => {
  const parts = [
    metric.maximumValue === undefined
      ? ""
      : `max ${String(metric.maximumValue)}`,
    metric.unavailableTrees === 0
      ? ""
      : `${String(metric.unavailableTrees)} of ${String(trees)} unmeasured`,
    metric.warningTrees === 0 ? "" : `${String(metric.warningTrees)} warning`,
  ].filter(Boolean);
  return metric.budget === "declared_per_tree_limit" && parts.length > 0
    ? [`${label} ${parts.join(", ")}`]
    : [];
};

/** Ownership and a next step show when due. */
const processResourceLines = ({
  admission,
  capability,
  cleanupUnknownTrees,
  fencedTrees,
  nextStep,
  observations,
  pressure,
}: LocalNodeStatusResult["processResources"]): string[] => {
  const measured = OBSERVED_METRICS.flatMap(([label, key]) =>
    formatMetric(label, observations[key], observations.treeCount),
  );
  return [
    `process resources: ${pressure} (${capability.mode}; hard limits ${capability.hardLimitEnforcement})`,
    `capacity: ${String(admission.usedTrees)}/${String(admission.capacity)} process trees in use${admission.state === "available" ? "" : `; ${admission.state}`}`,
    ...(cleanupUnknownTrees === 0
      ? []
      : [
          `ownership: ${String(fencedTrees)} fenced; ${String(cleanupUnknownTrees)} cleanup unknown`,
        ]),
    `observations: ${measured.length === 0 ? "none yet" : measured.join("; ")}`,
    ...(nextStep === "none"
      ? []
      : [`next step: ${processResourceNextStep(nextStep)}`]),
  ];
};

/** A person reads the Node's state. */
export const formatHumanStatus = ({ node }: CliStatusResult): string => {
  const lines = [
    `profile: ${node.profile}`,
    `pid: ${String(node.pid)}`,
    `instance: ${node.instanceId}`,
    `storage: ${node.storage.integrity} (${node.storage.journalMode})`,
    ...processResourceLines(node.processResources),
  ];
  return `Maia node ${node.lifecycle}\n${lines.map((line) => `  ${line}\n`).join("")}`;
};
