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
    case "upgrade_kernel":
      return "upgrade the Linux kernel to 6.12 or newer";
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

const BOTH = "refuses Codex and coding Claude Code Sessions";
const CODING_CLAUDE = "refuses coding Claude Code Sessions";

/**
 * The coding sandbox's `/proc` race mitigation: which Connections get it, or
 * why this host withholds it from every Connection.
 */
const procEnvironLines = (
  mitigation: NonNullable<
    LocalNodeStatusResult["executorHost"]
  >["procEnvironMitigation"],
): string[] => {
  if (mitigation === undefined) return [];
  return mitigation.state === "gateway_only"
    ? [
        "sandbox /proc mitigation: gateway Connections only (coding Claude Code Sessions on other Connections may fail commands on the /proc race)",
      ]
    : [
        `sandbox /proc mitigation: withheld (${mitigation.reason}); next step: the owner removes that setting or narrows it to hooks and permissions`,
      ];
};

/** Where the worker read denials lie, which Codex's sandbox must mount outside `/tmp`. */
const readDenialLines = (
  readDenials: NonNullable<
    LocalNodeStatusResult["executorHost"]
  >["readDenials"],
): string[] => {
  if (readDenials === undefined) return [];
  const fix =
    "next step: the owner sets XDG_RUNTIME_DIR and XDG_STATE_HOME, or runtime.root (and MAIA_HOME, if the auth file is there), to private folders outside /tmp and restarts the Node";
  return {
    ["inside_tmp"]: [
      `read denials: inside /tmp (refuses Codex Sessions); ${fix}`,
    ],
    ["outside_tmp"]: ["read denials: outside /tmp"],
    unreadable: [
      `read denials: unreadable, a link in their paths cannot be resolved (refuses Codex Sessions); ${fix}`,
    ],
  }[readDenials];
};

/** One line per prerequisite of the vendors' own sandboxes; Linux Nodes send them. */
const executorHostLines = (
  host: LocalNodeStatusResult["executorHost"],
): string[] => {
  if (host === undefined) return [];
  const userNamespaces = {
    allowed: "user namespaces: allowed",
    ["no_nesting"]: `user namespaces: no_nesting (${CODING_CLAUDE}); next step: the owner sets kernel.apparmor_restrict_unprivileged_userns=0 and stops enforcing the unpriv_bwrap AppArmor profile`,
    restricted: `user namespaces: restricted (${BOTH}); next step: the owner sets kernel.apparmor_restrict_unprivileged_userns=0`,
  } as const;
  return [
    host.bubblewrap === "found"
      ? "bubblewrap: found"
      : `bubblewrap: missing (${BOTH}); next step: the owner installs the bubblewrap package`,
    host.socat === "found"
      ? "socat: found"
      : `socat: missing (${CODING_CLAUDE}); next step: the owner installs the socat package`,
    userNamespaces[host.userNamespaces],
    ...readDenialLines(host.readDenials),
    ...procEnvironLines(host.procEnvironMitigation),
  ];
};

const days = (milliseconds: number): string => {
  const count = Math.floor(milliseconds / 86_400_000);
  if (count < 1) return "less than a day";
  return count === 1 ? "1 day" : `${String(count)} days`;
};

const eventLines = (events: CliStatusResult["node"]["storage"]["events"]) =>
  events === undefined
    ? []
    : [
        ...(events.oldestAgeMs === undefined
          ? []
          : [`events: history reaches back ${days(events.oldestAgeMs)}`]),
        ...(events.excessBytes > 0
          ? [`events: ${String(events.excessBytes)} bytes over the size limit`]
          : []),
        ...(events.checkpointBlocked === true
          ? ["events: checkpoint blocked"]
          : []),
      ];

const measurement = (value: number | undefined, digits: number, unit = "") =>
  value === undefined ? "unknown" : `${value.toFixed(digits)}${unit}`;

const hostLines = ({ host, hostHealth }: LocalNodeStatusResult): string[] => {
  const reading = hostHealth ?? host;
  const pressure = hostHealth?.pressure;
  const used = hostHealth?.cpuUsedPercent;
  return [
    `host pressure: ${pressure?.level ?? "unknown"}${pressure?.resources.length ? ` (${pressure.resources.join(", ")})` : ""}`,
    `CPU: ${used === undefined ? "" : `${used.toFixed(0)}% used, `}${measurement(reading?.loadPerCpu, 2)} load/core, ${measurement(hostHealth?.cpuCores, 0)} cores`,
    `RAM available: ${measurement(reading?.memoryAvailablePercent, 0, "%")}, ${measurement(hostHealth?.memoryAvailableGib, 1, " GiB")} of ${measurement(hostHealth?.memoryTotalGib, 1, " GiB")}`,
    `State disk free: ${measurement(reading?.diskFreePercent, 0, "%")}, ${measurement(hostHealth?.diskFreeGib, 1, " GiB")} of ${measurement(hostHealth?.diskTotalGib, 1, " GiB")}`,
    ...(hostHealth?.contributors ?? []).map(
      ({ cpuPercent, projectId, rssBytes, sampleWindowMs, sessionId, title }) =>
        `pressure from Session ${sessionId}${title === undefined ? "" : ` "${title}"`} (Project ${projectId}): CPU ${measurement(cpuPercent, 0, "%")}${sampleWindowMs === undefined ? "" : ` over ${measurement(sampleWindowMs / 1000, 0, " s")}`}, RAM ${measurement(rssBytes === undefined ? undefined : rssBytes / 1024 ** 3, 1, " GiB")}`,
    ),
  ];
};

/** A person reads the Node's state. */
export const formatHumanStatus = ({ node }: CliStatusResult): string => {
  const lines = [
    ...(node.hostName === undefined ? [] : [`host: ${node.hostName}`]),
    `profile: ${node.profile}`,
    `pid: ${String(node.pid)}`,
    `instance: ${node.instanceId}`,
    ...(node.version === undefined ? [] : [`version: ${node.version}`]),
    ...(node.commit === undefined ? [] : [`commit: ${node.commit}`]),
    ...(node.checkout === undefined
      ? []
      : [
          `checkout: ${node.checkout.branch ?? "(detached)"} at ${node.checkout.commit}`,
        ]),
    `storage: ${node.storage.integrity} (${node.storage.journalMode})`,
    ...(node.hostAuthority === undefined
      ? []
      : [`host authority: ${node.hostAuthority}`]),
    ...eventLines(node.storage.events),
    ...hostLines(node),
    ...processResourceLines(node.processResources),
    ...executorHostLines(node.executorHost),
  ];
  return `Maia node ${node.lifecycle}\n${lines.map((line) => `  ${line}\n`).join("")}`;
};
