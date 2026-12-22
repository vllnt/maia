import type { StatusTone } from "@maiaos/client-core/status-tone";

import { countText, percentText, relativeText, SETTINGS_HREF } from "../..";

import type {
  Health,
  Machine,
  MachineExecutor,
  MachineSession,
  MachineState,
  Transport,
} from "./model";
export const MACHINES_HREF = `${SETTINGS_HREF}/machines`;

/** The address of a machine's page, under the Machines section. */
export const machineHref = (id: string): string =>
  `${MACHINES_HREF}/${encodeURIComponent(id)}`;

/** A machine by its address in the list; none for an address the Node does not list. */
export const machineOf = (
  machines: readonly Machine[],
  id: string,
): Machine | undefined => machines.find((machine) => machine.id === id);

/** What the page says for a reading the Node does not report for a machine, and the ask that adds it. */
export const NOT_REPORTED = "Not reported yet";

const RANK: Readonly<Record<MachineState, number>> = {
  ["install-failed"]: 2,
  installing: 2,
  online: 0,
  ready: 1,
  ["remove-failed"]: 2,
  removed: 4,
  removing: 3,
  unknown: 0,
};

/** This machine first, then the ready ones, the busy or failed, the removed last, each by name. */
export const sortMachines = (
  machines: readonly Machine[],
): readonly Machine[] =>
  machines.toSorted(
    (left, right) =>
      RANK[left.state] - RANK[right.state] ||
      left.name.localeCompare(right.name, "en"),
  );

const STATE_VIEW: Readonly<
  Record<MachineState, { readonly label: string; readonly tone: StatusTone }>
> = {
  ["install-failed"]: { label: "Install failed", tone: "broken" },
  installing: { label: "Installing…", tone: "busy" },
  online: { label: "Online", tone: "ok" },
  ready: { label: "Ready", tone: "ok" },
  ["remove-failed"]: { label: "Removal failed", tone: "broken" },
  removed: { label: "Removed", tone: "off" },
  removing: { label: "Removing…", tone: "busy" },
  unknown: { label: "No reading", tone: "off" },
};

export const stateView = ({
  state,
}: Pick<Machine, "state">): {
  readonly label: string;
  readonly tone: StatusTone;
} => STATE_VIEW[state];

/** Calm below 80% of a limit, a warning from 80%, a block at 100%: the steps the provider meters take. */
const loadTone = (ratio: number): StatusTone => {
  if (ratio >= 1) return "broken";
  return ratio >= 0.8 ? "needs-you" : "off";
};

export type MeterView = {
  readonly figure: string;
  readonly percent: number;
  readonly tone: StatusTone;
};

/** A share used, 0 to 1, as a figure and the tone of its meter. */
export const meterOf = (ratio: number): MeterView => {
  const share = Number.isNaN(ratio) ? 0 : Math.min(1, Math.max(0, ratio));
  return {
    figure: percentText(share * 100),
    percent: share * 100,
    tone: loadTone(share),
  };
};

type ResourceReading = { readonly figure: string } & Partial<MeterView>;

const sizeText = (gib: number, disk: boolean) =>
  disk && gib >= 1024
    ? `${(gib / 1024).toFixed(2)} TiB`
    : `${Number(gib.toFixed(1))} GiB`;

const storageReading = (
  health: Health | undefined,
  kind: "disk" | "memory",
): ResourceReading => {
  const disk = kind === "disk";
  const total = disk ? health?.diskTotalGib : health?.memoryTotalGib;
  const free = disk ? health?.diskFreeGib : health?.memoryAvailableGib;
  if (total !== undefined && total > 0 && free !== undefined) {
    const used = Math.max(0, total - free);
    return {
      ...meterOf(used / total),
      figure: `${sizeText(used, disk)} / ${sizeText(total, disk)}`,
    };
  }
  const ratio = health?.[kind];
  return ratio === undefined ? { figure: "—" } : meterOf(ratio);
};

/** A load average has no percentage scale. */
const cpuReading = (health?: Health): ResourceReading => {
  if (health?.cpuUsedPercent !== undefined)
    return meterOf(health.cpuUsedPercent / 100);
  return {
    figure: health?.load === undefined ? "—" : `${health.load.toFixed(2)} load`,
  };
};

export const resourceReadings = (health?: Health) => [
  { label: "CPU", ...cpuReading(health) },
  { label: "Memory", ...storageReading(health, "memory") },
  { label: "Disk", ...storageReading(health, "disk") },
];

export type HealthRow = {
  readonly id: "disk" | "load" | "memory";
  readonly label: string;
  readonly meter: MeterView;
};

/** The meters of a machine whose Node reported its host; none otherwise. */
export const healthRows = ({ health }: Machine): readonly HealthRow[] =>
  health === undefined
    ? []
    : (
        [
          ["load", "CPU"],
          ["memory", "RAM"],
          ["disk", "Disk"],
        ] as const
      ).flatMap(([id, label]) => {
        const measured = health[id];
        return measured === undefined
          ? []
          : [{ id, label, meter: meterOf(measured) }];
      });

/** The word for a reading the Node could not take: never a zero. */
export const UNKNOWN = "unknown";

export type UsagePart = {
  readonly figure: string;
  readonly id: HealthRow["id"];
  readonly label: string;
  readonly tone: StatusTone;
};

/** CPU, RAM and disk as three short figures; each reads `unknown` while the Node reports no host. */
export const usageParts = (machine: Machine): readonly UsagePart[] => {
  const rows = healthRows(machine);
  return (["load", "memory", "disk"] as const).map((id) => {
    const row = rows.find((entry) => entry.id === id);
    return {
      figure:
        id === "load" && machine.health?.load !== undefined
          ? `${machine.health.load.toFixed(2)} load/core`
          : (row?.meter.figure ?? UNKNOWN),
      id,
      label: { disk: "Disk", load: "CPU", memory: "RAM" }[id],
      tone: row?.meter.tone ?? "off",
    };
  });
};

/** `3 of 8 Sessions`: what runs on the machine against its limit; none when the Node reports no limit. */
export const capacityText = ({ capacity }: Machine): string | undefined =>
  capacity === undefined
    ? undefined
    : `${String(capacity.active)} of ${countText(capacity.maximum, "Session", "Sessions")}`;

/** The executors the machine has, by name; a line for a machine with none. */
export const executorsText = ({ executors }: Machine): string => {
  const found = executors.filter(({ state }) => state === "available");
  return found.length === 0
    ? "No executor found"
    : found.map(({ name }) => name).join(", ");
};

const SIGN_IN: Readonly<
  Record<NonNullable<MachineExecutor["signIn"]>, string>
> = {
  ["signed-in"]: "Signed in",
  ["signed-out"]: "Not signed in",
  unknown: "Sign-in not checked yet",
};

/** One executor's line: found and signed in, or why not. Another machine's sign-in is not reported (M-5). */
export const executorText = (executor: MachineExecutor): string => {
  if (executor.state === "unavailable")
    return executor.reason ?? "Not found on this machine";
  return executor.signIn === undefined
    ? "Found · sign-in not reported yet"
    : `Found · ${SIGN_IN[executor.signIn]}`;
};

/**
 * The colour of an executor's line, as the CLI status reads it: red when it
 * cannot run a Session there or has no sign-in, green with one, gray while
 * the Node does not know.
 */
export const executorTone = ({
  signIn,
  state,
}: MachineExecutor): StatusTone => {
  if (state === "unavailable" || signIn === "signed-out") return "broken";
  return signIn === "signed-in" ? "ok" : "off";
};

export const transportText = (transport: Transport): string =>
  transport.kind === "local" ? "This machine" : `SSH to ${transport.host}`;

/** The machine's name, with its profile unless that is the default. */
export const nameText = ({ name, profile }: Machine): string =>
  profile === "default" ? name : `${name} · ${profile}`;

/** The machine's Maia version, with this Node's when the two differ. */
export const versionText = (
  { version }: Pick<Machine, "version">,
  nodeVersion?: string,
): string => {
  if (version === undefined) return "Version not reported";
  return nodeVersion === undefined || nodeVersion === version
    ? `Maia ${version}`
    : `Maia ${version}, this Node runs ${nodeVersion}`;
};

/** The updater's word on a machine, in one line. */
export const updateText = ({ update }: Machine): string => {
  if (update === undefined) return "The updater keeps no record of it";
  if (update.state === "unknown") return update.reason;
  if (update.repair !== undefined) return `Needs repair: ${update.repair}`;
  if (update.installing !== undefined) return `Installing ${update.installing}`;
  if (update.paused)
    return update.pauseReason === undefined
      ? "Updates paused"
      : `Updates paused: ${update.pauseReason}`;
  if (update.failed !== undefined)
    return `The update to ${update.failed} failed`;
  return "Up to date as far as the updater knows";
};

/** The head of the list: the machine count. */
export const summaryText = (machines: readonly Machine[]): string => {
  const others = machines.filter(
    ({ isThis, state }) => !isThis && state !== "removed",
  ).length;
  return others === 0
    ? "Only this machine so far. Add another to run Sessions on it."
    : `This machine and ${countText(others, "other", "others")}.`;
};

export type SessionView = {
  readonly meta: string;
  readonly motion: "run" | "wait";
  readonly state: { readonly label: string; readonly tone: StatusTone };
};

/** A Session's row on a machine: its executor, how long it has run, and what it does now. */
export const sessionView = (
  session: MachineSession,
  now: number,
): SessionView => {
  const started = relativeText(session.startedAt, now);
  return {
    meta: [
      session.executor,
      started === undefined ? undefined : `started ${started}`,
    ]
      .filter((part) => part !== undefined)
      .join(" · "),
    motion: session.state === "waiting" ? "wait" : "run",
    state:
      session.state === "waiting"
        ? { label: "Waiting for you", tone: "needs-you" }
        : { label: "Running", tone: "busy" },
  };
};

/** When the Node read its host, for the health block's foot. */
export const observedText = ({ health }: Machine, now: number): string => {
  if (health === undefined) return NOT_REPORTED;
  const ago = relativeText(health.observedAt, now);
  return ago === undefined ? "Read at an unknown time" : `Read ${ago}`;
};
