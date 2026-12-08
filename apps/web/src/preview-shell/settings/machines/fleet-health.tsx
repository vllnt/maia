"use client";

import { createContext, type ReactNode, use } from "react";

import { cn } from "@vllnt/ui";
import { Gauge } from "lucide-react";

import type { Health, HostPressure } from "./model";

import { TONE_TEXT } from "..";

export type FleetHost = {
  readonly health?: Health;
  readonly id: string;
  readonly name: string;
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

export const HostPressureNotice = () => {
  const attention =
    useFleetHealth()?.hosts.flatMap(({ health, id, name }) => {
      const pressure = health?.pressure;
      return pressure === undefined || pressure.level === "ok"
        ? []
        : [{ id, name, pressure }];
    }) ?? [];
  if (attention.length === 0) return null;
  return (
    <div
      className="flex max-h-28 shrink-0 items-start gap-2 overflow-auto border-b border-[oklch(var(--shell-divider))] px-4 py-2 text-sm"
      role="status"
    >
      <Gauge
        aria-hidden="true"
        className={cn("mt-0.5 size-4 shrink-0", TONE_TEXT["needs-you"])}
      />
      <ul className="min-w-0 break-words">
        {attention.map(({ id, name, pressure }) => (
          <li key={id}>
            {pressure.level === "busy"
              ? `${name} is busy`
              : healthTransitionTitle({ name, pressure })}{" "}
            · {pressureResources(pressure)}
          </li>
        ))}
      </ul>
    </div>
  );
};
