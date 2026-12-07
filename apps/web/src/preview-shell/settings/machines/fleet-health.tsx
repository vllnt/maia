"use client";

import { createContext, type ReactNode, use } from "react";

import { Gauge } from "lucide-react";

import type { Health, HostPressure } from "./model";

export type FleetHost = {
  readonly health?: Health;
  readonly id: string;
  readonly name: string;
};

export type HealthTransition = {
  readonly at: number;
  readonly id: string;
  readonly name: string;
  readonly overload?: HostPressure;
};

export type FleetHealth = {
  readonly hosts: readonly FleetHost[];
  readonly now: number;
  readonly transitions: readonly HealthTransition[];
};

const Fleet = createContext<FleetHealth | undefined>(undefined);

export const FleetHealthProvider = ({
  children,
  value,
}: {
  readonly children: ReactNode;
  readonly value: FleetHealth;
}) => <Fleet value={value}>{children}</Fleet>;

export const useFleetHealth = () => use(Fleet);

const RESOURCE = { cpu: "CPU", disk: "disk", memory: "RAM" } as const;

export const pressureResources = ({ resources }: HostPressure) =>
  resources.map((resource) => RESOURCE[resource]).join(", ");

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
      className="flex max-h-28 shrink-0 items-start gap-2 overflow-auto border-b border-[oklch(var(--status-needs-you)/0.6)] bg-[oklch(var(--status-needs-you)/0.12)] px-4 py-2 text-sm"
      role="status"
    >
      <Gauge aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <ul className="min-w-0 break-words">
        {attention.map(({ id, name, pressure }) => (
          <li key={id}>
            <strong>{name}</strong> is {pressure.level} ·{" "}
            {pressureResources(pressure)}
          </li>
        ))}
      </ul>
    </div>
  );
};
