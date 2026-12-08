import type { LocalNodeStatusResult } from "@maiaos/sdk";

const observedMetricKeys = [
  "cpuTimeMilliseconds",
  "fileDescriptorCount",
  "ioReadBytes",
  "ioWriteBytes",
  "observedPeakRssBytes",
  "processCount",
  "rssBytes",
] as const;

type ObservedMetric =
  LocalNodeStatusResult["processResources"]["observations"]["cpuTimeMilliseconds"];

const warningTreesFromMetric = (metric: ObservedMetric): number | undefined =>
  "warningTrees" in metric && typeof metric.warningTrees === "number"
    ? metric.warningTrees
    : undefined;

export const sumObservationWarningTrees = (
  observations: LocalNodeStatusResult["processResources"]["observations"],
): number =>
  observedMetricKeys.reduce((total, key) => {
    const warningTrees = warningTreesFromMetric(observations[key]);
    return warningTrees === undefined ? total : total + warningTrees;
  }, 0);

export type CliCompactStatusResult = {
  readonly admissionCaps?: LocalNodeStatusResult["admissionCaps"];
  readonly command: "status";
  readonly commit?: LocalNodeStatusResult["commit"];
  readonly executorHost?: LocalNodeStatusResult["executorHost"];
  readonly host?: LocalNodeStatusResult["host"];
  readonly hostAuthority?: LocalNodeStatusResult["hostAuthority"];
  readonly hostHealth?: LocalNodeStatusResult["hostHealth"];
  readonly hostName?: LocalNodeStatusResult["hostName"];
  readonly instanceId: LocalNodeStatusResult["instanceId"];
  readonly lifecycle: LocalNodeStatusResult["lifecycle"];
  readonly pid: LocalNodeStatusResult["pid"];
  readonly processResources: {
    readonly admission: {
      readonly capacity: LocalNodeStatusResult["processResources"]["admission"]["capacity"];
      readonly state: LocalNodeStatusResult["processResources"]["admission"]["state"];
      readonly usedTrees: LocalNodeStatusResult["processResources"]["admission"]["usedTrees"];
    };
    readonly capability: {
      readonly hardLimitEnforcement: LocalNodeStatusResult["processResources"]["capability"]["hardLimitEnforcement"];
      readonly mode: LocalNodeStatusResult["processResources"]["capability"]["mode"];
      readonly releaseQualified: LocalNodeStatusResult["processResources"]["capability"]["releaseQualified"];
    };
    readonly nextStep: LocalNodeStatusResult["processResources"]["nextStep"];
    readonly pressure: LocalNodeStatusResult["processResources"]["pressure"];
    readonly warningTrees: number;
  };
  readonly profile: LocalNodeStatusResult["profile"];
  readonly sourceCheckout?: LocalNodeStatusResult["sourceCheckout"];
  readonly storage: {
    readonly events?: LocalNodeStatusResult["storage"]["events"];
    readonly integrity: LocalNodeStatusResult["storage"]["integrity"];
    readonly journalMode: LocalNodeStatusResult["storage"]["journalMode"];
    readonly schemaVersion: LocalNodeStatusResult["storage"]["schemaVersion"];
  };
  readonly version?: LocalNodeStatusResult["version"];
};

const projectStatusAdmission = (
  admission: LocalNodeStatusResult["processResources"]["admission"],
): CliCompactStatusResult["processResources"]["admission"] => ({
  capacity: admission.capacity,
  state: admission.state,
  usedTrees: admission.usedTrees,
});

const projectStatusCapability = (
  capability: LocalNodeStatusResult["processResources"]["capability"],
): CliCompactStatusResult["processResources"]["capability"] => ({
  hardLimitEnforcement: capability.hardLimitEnforcement,
  mode: capability.mode,
  releaseQualified: capability.releaseQualified,
});

const projectProcessResources = (
  node: LocalNodeStatusResult,
): CliCompactStatusResult["processResources"] => ({
  admission: projectStatusAdmission(node.processResources.admission),
  capability: projectStatusCapability(node.processResources.capability),
  nextStep: node.processResources.nextStep,
  pressure: node.processResources.pressure,
  warningTrees: sumObservationWarningTrees(node.processResources.observations),
});

/** The health and identity fields the Node sends. */
const hostFacts = ({
  host,
  hostAuthority,
  hostHealth,
  hostName,
}: LocalNodeStatusResult): Pick<
  CliCompactStatusResult,
  "host" | "hostAuthority" | "hostHealth" | "hostName"
> => ({
  ...(hostHealth === undefined && host !== undefined ? { host } : {}),
  ...(hostAuthority === undefined ? {} : { hostAuthority }),
  ...(hostHealth === undefined ? {} : { hostHealth }),
  ...(hostName === undefined ? {} : { hostName }),
});

export const projectStatusResult = (
  node: LocalNodeStatusResult,
): CliCompactStatusResult => ({
  command: "status",
  ...(node.commit === undefined ? {} : { commit: node.commit }),
  ...(node.sourceCheckout === undefined
    ? {}
    : { sourceCheckout: node.sourceCheckout }),
  ...(node.admissionCaps === undefined
    ? {}
    : { admissionCaps: node.admissionCaps }),
  ...(node.executorHost === undefined
    ? {}
    : { executorHost: node.executorHost }),
  ...hostFacts(node),
  instanceId: node.instanceId,
  lifecycle: node.lifecycle,
  pid: node.pid,
  processResources: projectProcessResources(node),
  profile: node.profile,
  storage: {
    ...(node.storage.events === undefined
      ? {}
      : { events: node.storage.events }),
    integrity: node.storage.integrity,
    journalMode: node.storage.journalMode,
    schemaVersion: node.storage.schemaVersion,
  },
  ...(node.version === undefined ? {} : { version: node.version }),
});
