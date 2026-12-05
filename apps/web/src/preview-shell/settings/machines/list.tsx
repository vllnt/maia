import { cn } from "@vllnt/ui";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import type { Machine } from "./model";
import { UsageLine } from "./usage";
import {
  capacityText,
  executorsText,
  machineHref,
  nameText,
  sortMachines,
  stateView,
  summaryText,
  versionText,
} from "./view";

import { StatusChip } from "..";
import {
  Block,
  FOCUS,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  MUTED,
  Notice,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  TextLink,
} from "..";
const ROW_FOCUS =
  "has-[a:focus-visible]:outline has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-[oklch(var(--shell-text-secondary))]";

/** One machine: its name and state, its version, executors and room, its live CPU, RAM and disk. The whole row opens its page. */
const MachineRow = ({
  machine,
  nodeVersion,
}: {
  readonly machine: Machine;
  readonly nodeVersion?: string;
}) => {
  const state = stateView(machine);
  const capacity = capacityText(machine);
  return (
    <Item
      className={cn(
        "relative hover:bg-[oklch(var(--shell-row-hover))]",
        ROW_FOCUS,
      )}
    >
      <div className="flex items-center gap-x-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <TextLink
              className={cn(
                "after:absolute after:inset-0",
                ROW_TEXT,
                MEDIUM,
                PRIMARY,
                FOCUS,
                "focus-visible:outline-none",
              )}
              href={machineHref(machine.id)}
            >
              {nameText(machine)}
            </TextLink>
            {machine.isThis ? (
              <span className={cn(META_TEXT, MUTED)}>Home</span>
            ) : null}
          </p>
          <p className={cn("break-words", META_TEXT, SECONDARY)}>
            {[
              versionText(machine, machine.isThis ? undefined : nodeVersion),
              executorsText(machine),
              capacity,
            ]
              .filter((part) => part !== undefined)
              .join(" · ")}
          </p>
        </div>
        <StatusChip tone={state.tone}>{state.label}</StatusChip>
        <ChevronRight
          aria-hidden="true"
          className={cn("size-4 shrink-0", MUTED)}
        />
      </div>
      <p className="mt-1.5">
        {machine.isThis ? (
          <UsageLine machine={machine} />
        ) : (
          <span className={cn("font-mono", META_TEXT, MUTED)}>
            CPU, RAM, disk: not streamed yet
          </span>
        )}
      </p>
    </Item>
  );
};

/**
 * The machines, then the way to add one. `failed` holds the Node's words
 * when it would not list the other machines; `add` is the add block.
 */
export const MachinesSection = ({
  add,
  failed,
  machines,
  nodeVersion,
}: {
  readonly add: ReactNode;
  readonly failed?: string;
  readonly machines: readonly Machine[];
  readonly nodeVersion?: string;
}) => (
  <>
    <Notice>{failed ?? summaryText(machines)}</Notice>
    <Block count={machines.length} title="Machines">
      <ItemList>
        {sortMachines(machines).map((machine) => (
          <MachineRow
            key={machine.id}
            machine={machine}
            {...(nodeVersion === undefined ? {} : { nodeVersion })}
          />
        ))}
      </ItemList>
    </Block>
    <div id="add">{add}</div>
  </>
);
