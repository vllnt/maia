"use client";

import { createContext, type ReactNode, use } from "react";

import type { StatusTone } from "@maiaos/client-core/status-tone";
import { cn } from "@vllnt/ui";
import { EyeOff } from "lucide-react";

import { setMeterVisibility, useMeterVisibility } from "../../../browser-store";
import { DEFAULT_WORKSPACE_ID } from "../..";
import { pathOf, useFrameData } from "../../frame";
import { ShellLink } from "../../navigation";
import { useNodeSwitch } from "../../node-switch";
import { handleRailKey } from "../../rail";

import { MeterBar } from "./meter";
import type { Health, HostPressure } from "./model";
import { resourceReadings } from "./view";

import { StatusChip, TONE_BORDER } from "..";

export type FleetHost = {
  readonly health?: Health;
  readonly id: string;
  readonly name: string;
  /** Why the last read of the machine's Node gave no reading, in the page's words. */
  readonly unread?: string;
};

export type HealthTransition = {
  readonly at: number;
  readonly id: string;
  readonly name: string;
  readonly pressure?: HostPressure;
};

export type DiskIncident = {
  readonly at: number;
  readonly dismissed: boolean;
  readonly level: "overloaded" | "warn";
};

export type FleetHealth = {
  readonly active: ReadonlyMap<string, HealthTransition>;
  readonly diskIncidents: ReadonlyMap<string, DiskIncident>;
  readonly hosts: readonly FleetHost[];
  readonly now: number;
  readonly transitions: readonly HealthTransition[];
};

const Fleet = createContext<FleetHealth | undefined>(undefined);
const DismissDisk = createContext<((id: string, at: number) => void) | null>(
  null,
);

export const FleetHealthProvider = ({
  children,
  dismissDisk,
  value,
}: {
  readonly children: ReactNode;
  readonly dismissDisk: (id: string, at: number) => void;
  readonly value: FleetHealth;
}) => (
  <Fleet value={value}>
    <DismissDisk value={dismissDisk}>{children}</DismissDisk>
  </Fleet>
);

export const useFleetHealth = () => use(Fleet);
export const useDismissDisk = () => use(DismissDisk);

const RESOURCE = { cpu: "CPU", disk: "disk", memory: "RAM" } as const;

export const pressureResources = ({ resources }: HostPressure) =>
  resources.map((resource) => RESOURCE[resource]).join(", ");

export const healthTransitionId = ({ at, id, pressure }: HealthTransition) =>
  `host-pressure:${id}:${String(at)}:${pressure?.level ?? "recovered"}`;

export const healthTransitionTitle = ({
  name,
  pressure,
}: Pick<HealthTransition, "name" | "pressure">) =>
  pressure?.level === "warn"
    ? pressure.resources.includes("disk")
      ? `${name} is almost out of disk space`
      : `${name} is under pressure`
    : pressure?.level === "overloaded"
      ? `${name} is overloaded`
      : `${name} recovered`;

/** A host's state as a status tone: its Node's verdict, or `off` while it has no reading. */
const toneOf = ({ health }: FleetHost): StatusTone => {
  const level = health?.pressure?.level ?? health?.diskPressure;
  if (level === undefined) return "off";
  if (level === "ok") return "ok";
  return level === "overloaded" ? "broken" : "needs-you";
};

const RANK: readonly StatusTone[] = [
  "ok",
  "busy",
  "off",
  "needs-you",
  "broken",
];
const LABEL: Readonly<Record<StatusTone, string>> = {
  broken: "Overloaded",
  busy: "Reading",
  "needs-you": "Under pressure",
  off: "No reading",
  ok: "Healthy",
};

/** What the state rests on: the pressed resources, or why there is no reading. */
const detailOf = ({ health, unread }: FleetHost) => {
  const pressure = health?.pressure;
  if (pressure === undefined) return health === undefined ? unread : undefined;
  return pressure.level === "ok" ? undefined : pressureResources(pressure);
};

type Contributor = NonNullable<Health["contributors"]>[number];

const usageText = ({ cpuPercent, rssBytes }: Contributor) =>
  [
    cpuPercent === undefined ? "" : `CPU ${cpuPercent.toFixed(0)}%`,
    rssBytes === undefined
      ? ""
      : `RAM ${(rssBytes / 1024 ** 3).toFixed(1)} GiB`,
  ]
    .filter(Boolean)
    .join(" · ");

const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]";
const ROW = `flex w-full min-w-0 flex-col items-start rounded-[var(--shell-rail-row-radius)] py-1 pl-4 pr-1 text-left ${META} text-[oklch(var(--shell-rail-text))] outline-none hover:bg-[oklch(var(--shell-rail-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] [@media(pointer:coarse)]:min-h-11`;

/** Both the rail and the Inspector read the current Node from the fleet's existing subscription. */
export const ResourceMeters = ({
  className,
}: {
  readonly className?: string;
}) => {
  const hosts = useFleetHealth()?.hosts;
  const key = useNodeSwitch()?.current.key;
  const visible = useMeterVisibility();
  if (visible !== "on") return null;
  const host =
    key === undefined ? hosts?.[0] : hosts?.find(({ id }) => id === key);
  const title = `${host?.name ?? "Machine"} resources`;
  return (
    <section
      aria-label="Resource meters"
      className={cn(
        META,
        "px-2 py-1 text-[oklch(var(--shell-text-secondary))]",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate" title={title}>
          {title}
        </span>
        <button
          aria-label="Hide resource meters"
          className="inline-grid size-6 shrink-0 place-items-center rounded-[var(--radius-control)] hover:bg-[oklch(var(--shell-row-hover))] focus-visible:outline [@media(pointer:coarse)]:size-11"
          onClick={() => {
            setMeterVisibility("off");
          }}
          title="Hide resource meters"
          type="button"
        >
          <EyeOff aria-hidden="true" size={14} />
        </button>
      </div>
      <ul className="space-y-1">
        {resourceReadings(host?.health).map(
          ({ figure, label, percent, tone }) => (
            <li
              className="grid grid-cols-[auto_1fr] items-center gap-x-2"
              key={label}
            >
              <span>{label}</span>
              <span className="text-right tabular-nums">{figure}</span>
              {percent === undefined ? null : (
                <div className="col-span-2">
                  <MeterBar
                    figure={figure}
                    label={label}
                    percent={percent}
                    {...(tone === undefined ? {} : { tone })}
                  />
                </div>
              )}
            </li>
          ),
        )}
      </ul>
    </section>
  );
};

/** One Session behind a host's pressure: the Node switch selects its Node first; on a lone Node it links in this Workspace. */
const ContributorRow = ({
  contributor,
  hostId,
}: {
  readonly contributor: Contributor;
  readonly hostId: string;
}) => {
  const nodes = useNodeSwitch();
  const workspaceId = useFrameData()?.workspaceId ?? DEFAULT_WORKSPACE_ID;
  const { projectId, sessionId, title } = contributor;
  const body = (
    <>
      <span className="w-full truncate">{title ?? sessionId}</span>
      <span className="tabular-nums text-[oklch(var(--shell-rail-text-dim))]">
        {usageText(contributor)}
      </span>
    </>
  );
  return nodes === undefined ? (
    <ShellLink
      className={ROW}
      data-rail-row=""
      href={pathOf({ kind: "session", projectId, sessionId, workspaceId })}
      onKeyDown={handleRailKey}
    >
      {body}
    </ShellLink>
  ) : (
    <button
      className={ROW}
      data-rail-row=""
      onClick={() => {
        nodes.onSelect(hostId, { sessionId });
      }}
      onKeyDown={handleRailKey}
      type="button"
    >
      {body}
    </button>
  );
};

/**
 * The rail's Machine Health card, directly above Settings on every width:
 * each machine's state in colour and words, and the Sessions its Node names
 * behind CPU or memory pressure. A machine without a reading says why.
 */
export const MachineHealthCard = () => {
  const hosts = useFleetHealth()?.hosts ?? [];
  if (hosts.length === 0) return null;
  const worst = hosts
    .map(toneOf)
    .reduce((most, tone) =>
      RANK.indexOf(tone) > RANK.indexOf(most) ? tone : most,
    );
  return (
    <section
      aria-label="Machine health"
      className={cn(
        "mb-1 max-h-[min(16rem,40dvh)] shrink-0 overflow-y-auto rounded-lg border px-1 py-1.5",
        TONE_BORDER[worst],
      )}
      data-tone={worst}
    >
      <ul className="flex flex-col gap-1">
        {hosts.map((host) => (
          <li key={host.id}>
            <p className="flex min-w-0 items-center justify-between gap-2 px-1">
              <span
                className={cn(
                  META,
                  "min-w-0 truncate text-[oklch(var(--shell-text-primary))]",
                )}
              >
                {host.name}
              </span>
              <StatusChip plain tone={toneOf(host)}>
                {LABEL[toneOf(host)]}
              </StatusChip>
            </p>
            <p
              className={cn(
                META,
                "break-words px-1 text-[oklch(var(--shell-rail-text-dim))] empty:hidden",
              )}
            >
              {detailOf(host)}
            </p>
            {host.health?.contributors === undefined ? null : (
              <ul aria-label={`Sessions behind ${host.name}'s pressure`}>
                {host.health.contributors.map((contributor) => (
                  <li key={contributor.sessionId}>
                    <ContributorRow
                      contributor={contributor}
                      hostId={host.id}
                    />
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      <ResourceMeters />
    </section>
  );
};
