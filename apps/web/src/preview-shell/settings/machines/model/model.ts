import type { LocalNodeStatusResult } from "@maiaos/protocol";

/** How this Node reaches a machine: it runs on the machine, or it opens a secure shell to it. */
export type Transport =
  { readonly host: string; readonly kind: "ssh" } | { readonly kind: "local" };

type HostHealth = NonNullable<LocalNodeStatusResult["hostHealth"]>;
export type HostPressure = NonNullable<HostHealth["pressure"]>;

/** The reported readings as shares used, with the Node's absolute values and verdict. */
export type Health = Omit<
  HostHealth,
  "diskFreePercent" | "loadPerCpu" | "memoryAvailablePercent"
> & {
  readonly disk?: number;
  readonly load?: number;
  readonly memory?: number;
};

/** A Session running on a machine, cut to the fields the machine's page shows. */
export type MachineSession = {
  readonly executor: string;
  readonly href: string;
  readonly id: string;
  readonly startedAt: string;
  /** `waiting`: the Session asks the person something. */
  readonly state: "running" | "waiting";
  readonly title: string;
};

/** A vendor CLI on a machine: found or not (and why), and its sign-in when the Node reports one. */
export type MachineExecutor = {
  readonly id: string;
  readonly name: string;
  readonly reason?: string;
  readonly signIn?: "signed-in" | "signed-out" | "unknown";
  readonly state: "available" | "unavailable";
};

/**
 * The machine's state. This machine is `online` once its Node answered the
 * page, and `unknown` before that. Another machine has the state of its
 * record in `node.remote.list`, which says nothing about whether it answers
 * now (G12).
 */
export type MachineState =
  | "install-failed"
  | "installing"
  | "online"
  | "ready"
  | "remove-failed"
  | "removed"
  | "removing"
  | "unknown";

/** What the updater on this machine says about a machine's Node. */
export type MachineUpdate =
  | {
      readonly failed?: string;
      readonly installing?: string;
      /** The name the updater keeps the Node under: what an update or a rollback names. */
      readonly node: string;
      readonly paused: boolean;
      readonly pauseReason?: string;
      readonly repair?: string;
      readonly state: "recorded";
      readonly version?: string;
    }
  | { readonly reason: string; readonly state: "unknown" };

/**
 * One machine: this one, from `node.status`, or one of `node.remote.list`.
 * A field the Node does not report for a machine stays absent, never a guess:
 * health, capacity and Sessions come from this machine's own Node alone.
 */
export type Machine = {
  readonly capacity?: { readonly active: number; readonly maximum: number };
  /** The Node's words for a failed install or removal. */
  readonly error?: string;
  readonly executors: readonly MachineExecutor[];
  readonly health?: Health;
  /** The machine's address in Settings: its name, or `THIS_MACHINE_ID`. */
  readonly id: string;
  readonly isThis: boolean;
  readonly name: string;
  readonly profile: string;
  /** What a removal left on the host. */
  readonly remaining?: readonly string[];
  /** The record's revision, which a removal names. */
  readonly revision?: string;
  readonly sessions?: readonly MachineSession[];
  readonly state: MachineState;
  readonly transport: Transport;
  readonly update?: MachineUpdate;
  readonly version?: string;
};

/** This machine's address. Machine names are lowercase letters, digits and dashes, so it never clashes with one. */
export const THIS_MACHINE_ID = "this_machine";
