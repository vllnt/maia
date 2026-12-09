"use client";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import { type Fault, LOCAL_SHELL_NODE } from "../../connection";
import {
  HostProvider,
  type Loaded,
  useFlow,
  useHost as usePageHost,
  useLiveSource,
} from "../../host";
import { AddMachine, type MachineWait } from "../../preview-shell/onboarding";
import {
  type CardNode,
  SessionCardNodeProvider,
} from "../../preview-shell/session-card";
import {
  Block,
  entryOf,
  ItemList,
  Notice,
  SectionPage,
} from "../../preview-shell/settings";
import {
  INSTALL_UNAVAILABLE,
  JOIN_UNAVAILABLE,
  type Machine,
  MachineDetail,
  machineOf,
  MachinesSection,
  MachinesWidget,
  MissingItem,
  PAIR_UNAVAILABLE,
  REGISTER_UNAVAILABLE,
  useFleetHealth,
} from "../../preview-shell/settings/machines";

import { confirmUpdate, previewUpdate } from "./commands";
import {
  type HostReading,
  hostSource,
  type MachinesReading,
  machinesSource,
} from "./reads";
import { updateReceipt, updateReview } from "./reviews";
import { arrivedOf, machinesOf, pickerLoadOf, readyNamesOf } from "./view";

const valueOf = <TValue,>(state: Loaded<TValue, Fault>): TValue | undefined =>
  state.status === "ready" &&
  (state.refreshFault === undefined || state.refreshFault === "busy")
    ? state.value
    : undefined;

/** This machine's live host readings: one source, read every 5 seconds while on screen. */
const useHost = (): HostReading | undefined =>
  valueOf(useLiveSource(hostSource).state);

/** The shell's connections name remotes in its local registry. */
const useRemoteHealth = () => {
  const { nodes } = usePageHost();
  const fleet = useFleetHealth();
  return nodes?.current.key === LOCAL_SHELL_NODE.key
    ? new Map(
        fleet?.hosts.flatMap(({ health, id }) =>
          health === undefined ? [] : ([[id, health]] as const),
        ),
      )
    : undefined;
};

type Baseline = ReadonlySet<string> | undefined;

/**
 * Waits for a ready machine the page did not see when the person started
 * waiting: `baseline` holds the names ready then, and the list reads faster
 * while it holds a set.
 */
const useWait = (
  machines: readonly Machine[],
  baseline: Baseline,
  setBaseline: (next: Baseline) => void,
) => {
  const arrived =
    baseline === undefined ? undefined : arrivedOf(baseline, machines);
  const wait: MachineWait =
    baseline === undefined
      ? { status: "idle" }
      : arrived === undefined
        ? { status: "waiting" }
        : { name: arrived, status: "arrived" };
  return {
    handleStopWaiting: () => {
      setBaseline(undefined);
    },
    handleWait: () => {
      setBaseline(readyNamesOf(machines));
    },
    wait,
  };
};

/** The ways to add a machine: the CLI lines (register and install are not paired yet, M-1), a device code, Desktop. */
const AddBlock = ({
  machines,
  waiting,
}: {
  readonly machines: readonly Machine[];
  readonly waiting: ReturnType<typeof useWait>;
}) => {
  const [host, setHost] = useState("");
  return (
    <div className="space-y-6">
      <AddMachine
        host={host}
        install={INSTALL_UNAVAILABLE}
        onHost={setHost}
        onStopWaiting={waiting.handleStopWaiting}
        onWait={waiting.handleWait}
        register={REGISTER_UNAVAILABLE}
        wait={waiting.wait}
      />
      <Block title="Pair a device">
        <ItemList>
          <MissingItem
            text="Create a one-use code a phone, a browser or another Node signs in with."
            unavailable={PAIR_UNAVAILABLE}
          />
          <MissingItem
            text="On Desktop: let its own Node join this one."
            unavailable={JOIN_UNAVAILABLE}
          />
        </ItemList>
      </Block>
      {machines.length > 1 ? null : (
        <Notice>
          A machine you add runs its own Node; Sessions you start there run on
          it.
        </Notice>
      )}
    </div>
  );
};

/** The two speeds of the machine list's source, kept the same between renders. */
const SOURCES = { fast: machinesSource(true), slow: machinesSource(false) };

const failedText = (
  reading: MachinesReading | undefined,
): string | undefined =>
  reading?.remote.ok === false
    ? `The Node did not list the other machines: ${reading.remote.text}`
    : undefined;

/** Settings › Machines over the signed-in Node: this machine live, the registry, and the ways to add one. */
const Machines = () => {
  const host = useHost();
  const [baseline, setBaseline] = useState<Baseline>();
  const { state } = useLiveSource(
    baseline === undefined ? SOURCES.slow : SOURCES.fast,
  );
  const reading = valueOf(state);
  const machines = machinesOf(host?.status, reading, useRemoteHealth());
  const waiting = useWait(machines, baseline, setBaseline);
  const failed = failedText(reading);
  return (
    <SectionPage entry={entryOf("machines")}>
      <MachinesSection
        add={<AddBlock machines={machines} waiting={waiting} />}
        machines={machines}
        {...(failed === undefined ? {} : { failed })}
        {...(host?.status.version === undefined
          ? {}
          : { nodeVersion: host.status.version })}
      />
    </SectionPage>
  );
};

/** One machine's page: its live readings and Update now; Remove shows its CLI line until the Node pairs it (M-1). */
const OneMachine = ({ id }: { readonly id: string }) => {
  const host = useHost();
  const { refresh, state } = useLiveSource(SOURCES.slow);
  const reading = valueOf(state);
  const machine = machineOf(
    machinesOf(host?.status, reading, useRemoteHealth()),
    id,
  );
  const updateNode =
    machine?.update?.state === "recorded" ? machine.update.node : undefined;
  const update = useFlow({
    confirm: confirmUpdate,
    onDone: refresh,
    preview: () => previewUpdate(updateNode ?? ""),
    receipt: updateReceipt,
    review: updateReview,
  });
  if (machine === undefined)
    return (
      <Notice>
        {state.status === "ready"
          ? "The Node lists no machine at this address."
          : "Loading the machine…"}
      </Notice>
    );
  return (
    <MachineDetail
      machine={machine}
      now={host?.now ?? reading?.now ?? 0}
      {...(host?.status.version === undefined
        ? {}
        : { nodeVersion: host.status.version })}
      {...(updateNode === undefined ? {} : { update })}
    />
  );
};

/** The Machines widget over the signed-in Node, for the rail's widget slot. */
const Widget = () => {
  const host = useHost();
  const reading = valueOf(useLiveSource(SOURCES.slow).state);
  return (
    <MachinesWidget
      machines={machinesOf(host?.status, reading, useRemoteHealth())}
    />
  );
};

/*
 * Each screen mounts the page's connection itself, like every other live
 * entry: a route renders it outside the frame's own provider, and a read
 * outside one throws. The server render shows nothing until the page
 * connects.
 */

/** Settings › Machines over the page's connection. */
export const MachinesLive = () => (
  <HostProvider fallback={null}>
    <Machines />
  </HostProvider>
);

/** One machine's page over the page's connection. */
export const MachineLive = ({ id }: { readonly id: string }) => (
  <HostProvider fallback={null}>
    <OneMachine id={id} />
  </HostProvider>
);

/** The Machines widget over the page's connection. */
export const MachinesWidgetLive = () => (
  <HostProvider fallback={null}>
    <Widget />
  </HostProvider>
);

/** This machine's CPU load for the picker's machine segment: live, or `loadUnknown` while unread. */
export const useThisMachineLoad = () => pickerLoadOf(useHost()?.status);

/** Re-exported for screens that hold the reading themselves. */

export { type HostReading } from "./reads";

/** Reads the Node's host name every 5 seconds while it renders, and hands it on. */
const HostNameReader = ({
  onName,
}: {
  readonly onName: (name: string | undefined) => void;
}) => {
  const name = useHost()?.status.hostName;
  useEffect(() => {
    onName(name);
  }, [name, onName]);
  return null;
};

/** Gives each Session card the Node's host name (`node.status`), read while a card watches it. */
export const LiveSessionCardNode = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const [watchers, setWatchers] = useState(0);
  const [hostName, setHostName] = useState<string>();
  const watch = useCallback(() => {
    setWatchers((count) => count + 1);
    return () => {
      setWatchers((count) => count - 1);
    };
  }, []);
  const value = useMemo(
    (): CardNode => ({
      ...(hostName === undefined ? {} : { hostName }),
      watch,
    }),
    [hostName, watch],
  );
  return (
    <SessionCardNodeProvider value={value}>
      {watchers > 0 ? <HostNameReader onName={setHostName} /> : null}
      {children}
    </SessionCardNodeProvider>
  );
};
