import { cn } from "@vllnt/ui";

import { StatusChip } from "../..";
import { FOCUS, PRIMARY, ROW_TEXT, TextLink } from "../..";
import type { Machine } from "../model";
import { machineHref, nameText, sortMachines, stateView } from "../model";

import { UsageLine } from "./usage";
/**
 * The Machines widget: each machine with its state and its CPU, RAM and
 * disk readings, or unknown for a reading the Node did not report.
 */
export const MachinesWidget = ({
  machines,
}: {
  readonly machines: readonly Machine[];
}) => (
  <ul aria-label="Machines" className="space-y-1">
    {sortMachines(machines)
      .filter(({ state }) => state !== "removed")
      .map((machine) => {
        const state = stateView(machine);
        return (
          <li
            className="rounded-[6px] px-2 py-1.5 hover:bg-[oklch(var(--shell-row-hover))]"
            key={machine.id}
          >
            <div className="flex items-center justify-between gap-x-2">
              <TextLink
                className={cn("min-w-0 truncate", ROW_TEXT, PRIMARY, FOCUS)}
                href={machineHref(machine.id)}
              >
                {nameText(machine)}
              </TextLink>
              <StatusChip tone={state.tone}>{state.label}</StatusChip>
            </div>
            <UsageLine machine={machine} />
          </li>
        );
      })}
  </ul>
);
