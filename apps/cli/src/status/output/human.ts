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
    case "verify_native_host":
      return "verify the native process host";
  }
};

const formatObservedMetric = (
  label: string,
  metric: LocalNodeStatusResult["processResources"]["observations"]["cpuTimeMilliseconds"],
): string =>
  `${label} ${metric.state}${metric.maximumValue === undefined ? "" : ` max ${String(metric.maximumValue)}`}; budget ${metric.budget}; ${String(metric.warningTrees)} warning`;

/** A person reads the Node's state, and where to start. */
export const formatHumanStatus = (result: CliStatusResult): string => {
  const { node } = result;
  const resources = node.processResources;
  const observed = resources.observations;
  return `Maia node ${node.lifecycle}\n  profile: ${node.profile}\n  pid: ${String(node.pid)}\n  instance: ${node.instanceId}\n  storage: ${node.storage.integrity} (${node.storage.journalMode})\n  process resources: ${resources.pressure} (${resources.capability.mode}; hard limits ${resources.capability.hardLimitEnforcement}; release qualified ${String(resources.capability.releaseQualified)})\n  admission: ${resources.admission.state}; ${String(resources.admission.usedTrees)}/${String(resources.admission.capacity)} used; ${String(resources.admission.availableTrees)} available; ${String(resources.admission.queuedSpawns)} queued\n  ownership: ${String(resources.activeTrees)} active; ${String(resources.fencedTrees)} fenced; ${String(resources.cleanupUnknownTrees)} cleanup unknown; ${String(resources.supervision.watcherFibers)} watcher fibers\n  latest target observations: ${[
    formatObservedMetric("cpu-ms", observed.cpuTimeMilliseconds),
    formatObservedMetric("rss-bytes", observed.rssBytes),
    formatObservedMetric("peak-rss-bytes", observed.observedPeakRssBytes),
    formatObservedMetric("processes", observed.processCount),
    formatObservedMetric("fds", observed.fileDescriptorCount),
    formatObservedMetric("io-read-bytes", observed.ioReadBytes),
    formatObservedMetric("io-write-bytes", observed.ioWriteBytes),
  ].join(
    "; ",
  )}\n  observed-pressure termination: ${resources.capability.observedPressureTermination}; samples are advisory, not hard enforcement or automatic kill\n  inspect: --json compact; SDK lossless\n  next step: ${processResourceNextStep(resources.nextStep)}\n  get started: maia doctor checks accounts and integrations; maia setup uses the installed CLIs\n`;
};
