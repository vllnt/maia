import { useId } from "react";

import { cn, Input } from "@vllnt/ui";
import { LoaderCircle } from "lucide-react";

import {
  ActionButton,
  Block,
  INPUT,
  Item,
  ItemList,
  META_TEXT,
  MUTED,
  Notice,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../settings";
import { StatusChip } from "../settings";

import type { Blocked, Loadable, MachineRow, MachinesView } from "./model";
import { BlockedNote, SkeletonRows } from "./parts";

/** Whether the page is waiting for a machine the person adds from its own CLI. */
export type MachineWait =
  | { readonly name: string; readonly status: "arrived" }
  | { readonly status: "idle" }
  | { readonly status: "waiting" };

export type MachinesStepProps = {
  readonly host: string;
  readonly onHost: (host: string) => void;
  readonly onStopWaiting: () => void;
  readonly onWait: () => void;
  readonly view: Loadable<MachinesView>;
  readonly wait: MachineWait;
};

/** A command with the host the person typed in place of `<host>`. */
const withHost = (blocked: Blocked, host: string): Blocked =>
  blocked.command === undefined || host.trim() === ""
    ? blocked
    : { ...blocked, command: blocked.command.replace("<host>", host.trim()) };

const Waiting = ({
  onStopWaiting,
  onWait,
  wait,
}: Pick<MachinesStepProps, "onStopWaiting" | "onWait" | "wait">) => {
  if (wait.status === "arrived")
    return (
      <p className="flex items-center gap-x-2" role="status">
        <StatusChip tone="ok">Ready</StatusChip>
        <span className={cn(ROW_TEXT, PRIMARY)}>{wait.name} is ready.</span>
      </p>
    );
  if (wait.status === "waiting")
    return (
      <div className="flex flex-wrap items-center gap-2" role="status">
        <span
          className={cn(
            "inline-flex items-center gap-x-1.5",
            ROW_TEXT,
            SECONDARY,
          )}
        >
          <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
          Waiting for the Node to list a new ready machine…
        </span>
        <ActionButton onClick={onStopWaiting}>Stop waiting</ActionButton>
      </div>
    );
  return (
    <ActionButton onClick={onWait}>I ran it: wait for the machine</ActionButton>
  );
};

/** One machine the Node runs on: its name, version and executors, and its state. */
const MachineItem = ({ machine }: { readonly machine: MachineRow }) => (
  <Item className="flex items-start justify-between gap-x-3">
    <div className="min-w-0">
      <p className={cn(ROW_TEXT, PRIMARY)}>{machine.name}</p>
      <p className={cn(META_TEXT, SECONDARY)}>
        {[
          machine.version === undefined ? undefined : `Maia ${machine.version}`,
          machine.executors.length === 0
            ? "No executor available"
            : machine.executors.join(", "),
        ]
          .filter((part) => part !== undefined)
          .join(" · ")}
      </p>
    </div>
    <StatusChip tone={machine.tone}>{machine.state}</StatusChip>
  </Item>
);

/** How to add a machine: its SSH host fills in the CLI lines, then the page follows the list. Settings › Machines shows the same block. */
export const AddMachine = ({
  host,
  install,
  onHost,
  onStopWaiting,
  onWait,
  register,
  wait,
}: Omit<MachinesStepProps, "view"> & {
  readonly install: Blocked;
  readonly register: Blocked;
}) => {
  const hostId = useId();
  return (
    <Block title="Add a machine">
      <div className="space-y-1 px-4 pt-3">
        <label className={cn(META_TEXT, SECONDARY)} htmlFor={hostId}>
          Its SSH host, as the Node&apos;s machine reaches it
        </label>
        <Input
          autoComplete="off"
          className={cn(INPUT, "font-mono")}
          id={hostId}
          onChange={(event) => {
            onHost(event.target.value);
          }}
          placeholder="user@machine"
          spellCheck={false}
          value={host}
        />
      </div>
      <BlockedNote
        blocked={withHost(install, host)}
        title="Install Maia there"
      />
      <BlockedNote
        blocked={withHost(register, host)}
        title="Or register a machine already running Maia"
      />
      <div className="border-t border-[oklch(var(--shell-divider))] px-4 py-3">
        <Waiting onStopWaiting={onStopWaiting} onWait={onWait} wait={wait} />
      </div>
    </Block>
  );
};

/**
 * Machines: what `node.remote.list` reports, and how to add one. Adding runs
 * from the Node's CLI today, so the step fills in the command, then follows
 * the list until a new machine is ready.
 */
export const MachinesStep = ({ view, ...props }: MachinesStepProps) => {
  if (view.status === "loading")
    return (
      <Block title="Machines">
        <SkeletonRows count={2} />
      </Block>
    );
  if (view.status === "failed") return <Notice>{view.text}</Notice>;
  const { install, machines, pair, register } = view.value;
  return (
    <div className="space-y-6">
      <Block count={machines.length} title="Machines this Node runs on">
        {machines.length === 0 ? (
          <p className={cn("px-4 py-3", ROW_TEXT, MUTED)}>
            Only this Node&apos;s own machine so far.
          </p>
        ) : (
          <ItemList>
            {machines.map((machine) => (
              <MachineItem key={machine.name} machine={machine} />
            ))}
          </ItemList>
        )}
      </Block>
      <AddMachine {...props} install={install} register={register} />
      <Block title="Pair a device">
        <BlockedNote blocked={pair} title="Create a pairing code" />
      </Block>
    </div>
  );
};
