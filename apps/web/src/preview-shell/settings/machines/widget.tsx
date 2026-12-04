import { cn } from "@vllnt/ui";

import type { Machine } from "./model";
import { UsageLine } from "./usage";
import { machineHref, nameText, sortMachines, stateView } from "./view";

import { StatusChip } from "..";
import { FOCUS, META_TEXT, MUTED, PRIMARY, ROW_TEXT, TextLink } from "..";
/**
 * The Machines widget: each machine with its state and, for this one, live
 * CPU, RAM and disk. Another machine's readings wait for the stream through
 * this Node (M-2), and the row says so rather than showing a figure.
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
            {machine.isThis ? (
              <UsageLine machine={machine} />
            ) : (
              <span className={cn("font-mono", META_TEXT, MUTED)}>
                not streamed yet
              </span>
            )}
          </li>
        );
      })}
  </ul>
);
