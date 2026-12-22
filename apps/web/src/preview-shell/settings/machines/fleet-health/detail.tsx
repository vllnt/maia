import { cn } from "@vllnt/ui";
import { ChevronLeft } from "lucide-react";

import { AsciiSpinner } from "../../../ascii";
import { StatusChip, TONE_TEXT } from "../..";
import {
  Block,
  Field,
  FieldList,
  FOCUS,
  Item,
  ItemList,
  LinkButton,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  sectionHref,
  TextLink,
} from "../..";
import type { Machine, MachineSession } from "../model";
import { MissingItem, UnavailableItem } from "../model";
import {
  MOVE,
  PAUSE,
  PORTS_UNAVAILABLE,
  RELAY_UNAVAILABLE,
  removeUnavailable,
  SESSION_USAGE_UNAVAILABLE,
} from "../model";
import { HealthMeter } from "../model";
import {
  capacityText,
  executorText,
  executorTone,
  healthRows,
  MACHINES_HREF,
  nameText,
  NOT_REPORTED,
  observedText,
  sessionView,
  stateView,
  transportText,
  UNKNOWN,
  updateText,
  usageParts,
  versionText,
} from "../model";

import { pressureResources } from "./fleet-health";
import { FlowAction, type FlowControls } from "./flow";
/** Where rollbacks and the updater's history live. */
const UPDATES_HREF = "/updates";

/** What sets a CLI up on another machine until the Node forwards it there. */
const SETUP_THERE =
  "maia connection install <claude-code|codex-cli> && maia login";

export type MachineDetailProps = {
  readonly machine: Machine;
  readonly nodeVersion?: string;
  readonly now: number;
  /** Absent while the updater keeps no record of the machine. */
  readonly update?: FlowControls;
};

const SessionItem = ({
  now,
  session,
}: {
  readonly now: number;
  readonly session: MachineSession;
}) => {
  const view = sessionView(session, now);
  return (
    <Item className="flex items-center gap-x-3">
      <div className="min-w-0 flex-1">
        <TextLink
          className={cn("block truncate", ROW_TEXT, MEDIUM, PRIMARY, FOCUS)}
          href={session.href}
        >
          {session.title}
        </TextLink>
        <p className={cn("truncate", META_TEXT, SECONDARY)}>{view.meta}</p>
      </div>
      <span
        className={cn(
          "inline-flex shrink-0 items-center gap-x-1.5",
          META_TEXT,
          TONE_TEXT[view.state.tone],
        )}
      >
        <span aria-hidden="true">
          <AsciiSpinner label={view.state.label} motion={view.motion} />
        </span>
        {view.state.label}
      </span>
    </Item>
  );
};

/** The Sessions running here, each Session's own CPU and RAM (not read yet), and moving one away. */
const SessionsBlock = ({
  machine,
  now,
}: {
  readonly machine: Machine;
  readonly now: number;
}) => {
  const { sessions } = machine;
  return (
    <Block count={sessions?.length} title="Sessions running here">
      <ItemList>
        {sessions === undefined ? (
          <MissingItem
            text="This Node can't list another machine's Sessions yet."
            unavailable={RELAY_UNAVAILABLE}
          />
        ) : sessions.length === 0 ? (
          <Item>
            <p className={cn(ROW_TEXT, MUTED)}>No Session runs here now.</p>
          </Item>
        ) : (
          sessions.map((session) => (
            <SessionItem key={session.id} now={now} session={session} />
          ))
        )}
        <MissingItem
          text="CPU and RAM per Session: not read yet."
          unavailable={SESSION_USAGE_UNAVAILABLE}
        />
        <UnavailableItem action={MOVE} />
      </ItemList>
    </Block>
  );
};

/** The way back to the list, the machine's name as the page heading, and a line about it. */
const Heading = ({ machine }: { readonly machine: Machine }) => (
  <>
    <TextLink
      className={cn(
        "-ml-2 mb-3 inline-flex h-9 items-center gap-x-1 rounded-[var(--shell-rail-row-radius)] px-2 hover:bg-[oklch(var(--shell-row-hover))]",
        ROW_TEXT,
        MEDIUM,
        PRIMARY,
        FOCUS,
      )}
      href={MACHINES_HREF}
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      Machines
    </TextLink>
    <h1
      className={cn(
        "text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] leading-[var(--shell-lh-body)]",
        PRIMARY,
      )}
    >
      {nameText(machine)}
    </h1>
    <p className={cn("mt-0.5", META_TEXT, SECONDARY)}>
      {machine.isThis
        ? "Home: the Node you signed in to runs here, and reaches the other machines."
        : "A machine this Node registered. It runs its own Node and Sessions."}
    </p>
  </>
);

const StatusBlock = ({
  machine,
  nodeVersion,
}: {
  readonly machine: Machine;
  readonly nodeVersion?: string;
}) => {
  const state = stateView(machine);
  return (
    <Block title="Machine">
      <FieldList>
        <Field label="Status">
          <StatusChip tone={state.tone}>{state.label}</StatusChip>
        </Field>
        {machine.error === undefined ? null : (
          <Field label="Error">
            <span className={TONE_TEXT.broken}>{machine.error}</span>
          </Field>
        )}
        <Field label="Reached by">{transportText(machine.transport)}</Field>
        <Field label="Version">
          {versionText(machine, machine.isThis ? undefined : nodeVersion)}
        </Field>
        <Field label="Capacity">{capacityText(machine) ?? NOT_REPORTED}</Field>
        {machine.remaining === undefined ||
        machine.remaining.length === 0 ? null : (
          <Field label="Left on the host">{machine.remaining.join(", ")}</Field>
        )}
      </FieldList>
    </Block>
  );
};

const gibText = (available?: number, total?: number) =>
  available === undefined && total === undefined
    ? undefined
    : `${available?.toFixed(1) ?? UNKNOWN} of ${total?.toFixed(1) ?? UNKNOWN} GiB`;

/** The selected machine's CPU, RAM and state disk. */
const UsageBlock = ({
  machine,
  now,
}: {
  readonly machine: Machine;
  readonly now: number;
}) => {
  const rows = healthRows(machine);
  const health = machine.health;
  const pressure = health?.pressure;
  const amounts = {
    disk: gibText(health?.diskFreeGib, health?.diskTotalGib),
    load:
      health?.cpuCores === undefined ? undefined : `${health.cpuCores} cores`,
    memory: gibText(health?.memoryAvailableGib, health?.memoryTotalGib),
  };
  return (
    <Block title="CPU, RAM and disk">
      <FieldList>
        <Field label="Pressure">
          {pressure?.level ?? UNKNOWN}
          {pressure?.resources.length
            ? ` · ${pressureResources(pressure)}`
            : ""}
        </Field>
        {usageParts(machine).map(({ figure, id, label }) => {
          const meter = rows.find((row) => row.id === id)?.meter;
          return (
            <Field key={id} label={label}>
              <span className="inline-flex flex-wrap items-center gap-x-2">
                {id === "load" || meter === undefined ? (
                  <span className={cn("font-mono", MUTED)}>{figure}</span>
                ) : (
                  <HealthMeter
                    label={label}
                    meter={meter}
                    owner={machine.name}
                  />
                )}
                {amounts[id] === undefined ? null : (
                  <span className={cn(META_TEXT, MUTED)}>
                    {amounts[id]}
                    {id === "load"
                      ? ""
                      : id === "disk"
                        ? " free"
                        : " available"}
                  </span>
                )}
              </span>
            </Field>
          );
        })}
        <Field label="Read">
          <span aria-live="polite">{observedText(machine, now)}</span>
        </Field>
      </FieldList>
    </Block>
  );
};

/** The executors on the machine: found or why not, and their sign-in when the Node reports it. */
const ExecutorsBlock = ({ machine }: { readonly machine: Machine }) => (
  <Block count={machine.executors.length} title="Executors">
    <ItemList>
      {machine.executors.length === 0 ? (
        <Item>
          <p className={cn(ROW_TEXT, MUTED)}>No executor reported.</p>
        </Item>
      ) : (
        machine.executors.map((executor) => (
          <Item
            className="flex items-baseline justify-between gap-x-3"
            key={executor.id}
          >
            <span className={cn(ROW_TEXT, PRIMARY)}>{executor.name}</span>
            <StatusChip plain tone={executorTone(executor)}>
              {executorText(executor)}
            </StatusChip>
          </Item>
        ))
      )}
      <Item className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        {machine.isThis ? (
          <>
            <p className={cn(META_TEXT, SECONDARY)}>
              Install a CLI, update it or sign an account in.
            </p>
            <LinkButton href={sectionHref("clis")}>
              CLIs and accounts
            </LinkButton>
          </>
        ) : (
          <p className={cn(META_TEXT, SECONDARY)}>
            {"This page sets CLIs up on the Node's own machine. On "}
            {machine.name}, run <code className="font-mono">{SETUP_THERE}</code>{" "}
            there.
          </p>
        )}
      </Item>
    </ItemList>
  </Block>
);

/** The updater's word, Update now (preview → confirm → receipt), and where rollbacks live. */
const UpdatesBlock = ({
  machine,
  update,
}: {
  readonly machine: Machine;
  readonly update?: FlowControls;
}) => (
  <Block title="Updates">
    <ItemList>
      <Item className="flex flex-col gap-y-2 sm:flex-row sm:items-center sm:justify-between sm:gap-x-4">
        <p className={cn(ROW_TEXT, PRIMARY)}>{updateText(machine)}</p>
        <LinkButton href={UPDATES_HREF}>Rollback and history</LinkButton>
      </Item>
      {update === undefined ? null : (
        <FlowAction
          controls={update}
          detail="Ask the updater to install the newest release on this machine."
          label="Update now"
        />
      )}
    </ItemList>
  </Block>
);

/** Ports that agents' apps open here: none read yet. */
const PortsBlock = () => (
  <Block title="Open ports">
    <ItemList>
      <MissingItem
        text="No port list yet: the Node doesn't report the ports apps listen on."
        unavailable={PORTS_UNAVAILABLE}
      />
    </ItemList>
  </Block>
);

/** Pause new Sessions (no op yet, M-4) and Remove (not paired yet, M-1): each its CLI line or missing op. */
const ManageBlock = ({ machine }: { readonly machine: Machine }) => (
  <Block title="Manage this machine">
    <ItemList>
      <UnavailableItem action={PAUSE} />
      {machine.isThis || machine.state === "removed" ? null : (
        <UnavailableItem action={removeUnavailable(machine.name)} />
      )}
    </ItemList>
    {machine.isThis ? (
      <p className={cn("mt-2 px-1", META_TEXT, MUTED)}>
        Home can&apos;t remove itself. Its private network, devices and restart
        live in Settings › Node.
      </p>
    ) : null}
  </Block>
);

/** One machine: state, live usage, executors, Sessions, updates, open ports and what a person can do to it. */
export const MachineDetail = ({
  machine,
  nodeVersion,
  now,
  update,
}: MachineDetailProps) => (
  <div>
    <Heading machine={machine} />
    <div className="mt-6 space-y-6">
      <StatusBlock
        machine={machine}
        {...(nodeVersion === undefined ? {} : { nodeVersion })}
      />
      <UsageBlock machine={machine} now={now} />
      <ExecutorsBlock machine={machine} />
      <SessionsBlock machine={machine} now={now} />
      <UpdatesBlock
        machine={machine}
        {...(update === undefined ? {} : { update })}
      />
      <PortsBlock />
      <ManageBlock machine={machine} />
    </div>
  </div>
);
