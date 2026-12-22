"use client";

import { createContext, type ReactNode, use } from "react";

import type { StatusTone } from "@maiaos/client-core/status-tone";
import { cn } from "@vllnt/ui";
import { EyeOff } from "lucide-react";

import {
  setMeterVisibility,
  useMeterVisibility,
} from "../../../../browser-store";
import { DEFAULT_WORKSPACE_ID } from "../../..";
import { pathOf, useFrameData } from "../../../frame";
import { ShellLink } from "../../../navigation";
import { useNodeSwitch } from "../../../node-switch";
import { handleRailKey } from "../../../rail";
import { StatusChip, TONE_BORDER } from "../..";
import type { Health, HostPressure } from "../model";
import { MeterBar } from "../model";
import { resourceReadings } from "../model";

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

/** Distinct Node/machine identity: primary medium name paired with compact monospace ID. */
export const HostIdentity = ({
  id,
  name,
}: {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
}) => {
  const label = name?.trim() ?? "";
  const tag = id?.trim() ?? "";
  if (label === "" && tag === "") return null;
  if (label === "" || label === tag) {
    const text = tag || label;
    return (
      <span
        className={cn(
          META,
          "min-w-0 truncate font-mono font-medium text-[oklch(var(--shell-text-primary))]",
        )}
        title={text}
      >
        {text}
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span
        className={cn(
          META,
          "min-w-0 truncate font-medium text-[oklch(var(--shell-text-primary))]",
        )}
        title={label}
      >
        {label}
      </span>
      {tag === "" ? null : (
        <span
          className="shrink-0 font-mono text-[11px] text-[oklch(var(--shell-text-secondary))]"
          title={tag}
        >
          {tag}
        </span>
      )}
    </span>
  );
};

const HideMetersButton = () => (
  <button
    aria-label="Hide resource meters"
    className="inline-grid size-6 shrink-0 place-items-center rounded-[var(--radius-control)] text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] focus-visible:outline [@media(pointer:coarse)]:size-11"
    onClick={() => {
      setMeterVisibility("off");
    }}
    title="Hide resource meters"
    type="button"
  >
    <EyeOff aria-hidden="true" size={14} />
  </button>
);

const hostOf = (hosts: readonly FleetHost[] | undefined, key?: string) =>
  key === undefined
    ? hosts?.[0]
    : (hosts?.find(({ id }) => id === key) ?? hosts?.[0]);

type ResourceMetersProps = {
  readonly className?: string;
  readonly forceVisible?: boolean;
  readonly header?: ReactNode;
  readonly hideHeader?: boolean;
  readonly hostId?: string | undefined;
};

/** Both the rail and the Inspector read a Node's resources from the fleet subscription. */
export const ResourceMeters = ({
  className,
  forceVisible = false,
  header,
  hideHeader = false,
  hostId,
}: ResourceMetersProps) => {
  const hosts = useFleetHealth()?.hosts;
  const switchKey = useNodeSwitch()?.current.key;
  const visible = useMeterVisibility();
  if (!forceVisible && visible !== "on") return null;
  const host = hostOf(hosts, hostId ?? switchKey);
  const list = (
    <ul className="min-w-0 flex-1 space-y-1">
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
  );
  const body =
    header === undefined ? (
      <div className="flex items-start gap-1.5">
        {list}
        <HideMetersButton />
      </div>
    ) : (
      <>
        <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
          {header}
          <HideMetersButton />
        </div>
        {list}
      </>
    );
  return (
    <section
      aria-label="Resource meters"
      className={cn(
        META,
        "px-2 py-1 text-[oklch(var(--shell-text-secondary))]",
        className,
      )}
    >
      {hideHeader ? list : body}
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

const orderHosts = (
  hosts: readonly FleetHost[],
  activeKey?: string,
): readonly FleetHost[] =>
  hosts.toSorted((a, b) => {
    const aActive = a.id === activeKey ? 1 : 0;
    const bActive = b.id === activeKey ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    return RANK.indexOf(toneOf(b)) - RANK.indexOf(toneOf(a));
  });

type HostRowProps = {
  readonly forceVisible: boolean;
  readonly host: FleetHost;
  readonly isCurrent: boolean;
  readonly multi: boolean;
  readonly onSelect?: () => void;
  readonly showHide: boolean;
};

const HostRow = ({
  forceVisible,
  host,
  isCurrent,
  multi,
  onSelect,
  showHide,
}: HostRowProps) => {
  const tone = toneOf(host);
  const identity = <HostIdentity id={host.id} name={host.name} />;
  return (
    <li className={cn(multi ? "py-1.5 first:pt-0.5 last:pb-0" : "")}>
      <div className="flex min-w-0 items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-center gap-1.5">
          {multi && !isCurrent && onSelect !== undefined ? (
            <button
              className="flex min-w-0 items-baseline gap-1.5 rounded-[var(--radius-control)] text-left hover:underline focus-visible:outline"
              onClick={onSelect}
              type="button"
            >
              {identity}
            </button>
          ) : (
            identity
          )}
          {multi && isCurrent ? (
            <span className="shrink-0 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-1 text-[10px] leading-tight text-[oklch(var(--shell-text-secondary))]">
              Current
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <StatusChip plain tone={tone}>
            {LABEL[tone]}
          </StatusChip>
          {!multi && showHide ? <HideMetersButton /> : null}
        </div>
      </div>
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
              <ContributorRow contributor={contributor} hostId={host.id} />
            </li>
          ))}
        </ul>
      )}
      <ResourceMeters
        className="mt-1 px-1 py-0.5"
        forceVisible={forceVisible}
        hideHeader
        hostId={host.id}
      />
    </li>
  );
};

/**
 * The rail's Machine Health card, directly above Settings on every width:
 * each machine's identity, state, pressure contributors, and own resource meters.
 */
export const MachineHealthCard = ({
  forceVisible = false,
}: {
  readonly forceVisible?: boolean;
} = {}) => {
  const hosts = useFleetHealth()?.hosts ?? [];
  const nodes = useNodeSwitch();
  const visible = useMeterVisibility();
  if (hosts.length === 0) return null;
  const activeKey = nodes?.current.key ?? hosts[0]?.id;
  const ordered = orderHosts(hosts, activeKey);
  const multi = ordered.length > 1;
  const showHide = forceVisible || visible === "on";
  const worst = ordered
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
      {multi ? (
        <div className="mb-1 flex items-center justify-between gap-2 border-b border-[oklch(var(--shell-divider))] px-1 pb-1">
          <span
            className={cn(
              META,
              "font-medium tabular-nums text-[oklch(var(--shell-text-secondary))]",
            )}
          >
            {`${String(ordered.length)} Nodes`}
          </span>
          {showHide ? <HideMetersButton /> : null}
        </div>
      ) : null}
      <ul
        className={cn(
          "flex flex-col",
          multi ? "divide-y divide-[oklch(var(--shell-divider))]" : "gap-1",
        )}
      >
        {ordered.map((host) => (
          <HostRow
            forceVisible={forceVisible}
            host={host}
            isCurrent={host.id === activeKey}
            key={host.id}
            multi={multi}
            {...(nodes === undefined
              ? {}
              : {
                  onSelect: () => {
                    nodes.onSelect(host.id, "workspace");
                  },
                })}
            showHide={showHide}
          />
        ))}
      </ul>
    </section>
  );
};
