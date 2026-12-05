import {
  detectedReadinessOf,
  EXECUTOR_READINESS,
} from "@maiaos/client-core/status-tone";
import {
  sessionAcceptsModel,
  sessionEffortLevels,
  sessionPermissionModes,
  VENDOR_EXECUTOR_IDS,
} from "@maiaos/protocol";
import type {
  ConnectionDetectResult,
  ConnectionListResult,
  RemoteNodeListResult,
} from "@maiaos/sdk";

import type {
  PickerExecutorOffer,
  PickerMachineOffer,
  PickerOffer,
} from "../../preview-shell/conversation/picker";
import { executorNameOf } from "../../preview-shell/executor-icon";

import { GATEWAY_EXECUTOR, glyphOf } from "..";

type ConnectionRecord = ConnectionListResult["items"][number];
type Detected = ConnectionDetectResult["executors"][number];
type RemoteRecord = RemoteNodeListResult["nodes"][number];

/** Everything the Node says that the picker offers, read in one go. */
export type PickerSources = {
  readonly connections: readonly ConnectionRecord[];
  /** `connection.detect`; absent when the Node refused or lacks it. */
  readonly detected?: ConnectionDetectResult;
  /** The model ids each Connection listed (`connection.models.list`), by Connection id. */
  readonly models: ReadonlyMap<string, readonly string[]>;
  /** The clock at the read, in milliseconds. */
  readonly now: number;
  /** `node.remote.list`; absent when the Node refused or lacks it. */
  readonly remote?: RemoteNodeListResult;
};

/** The machine id of the Node the page signs in to: every Session starts here today. */
export const THIS_NODE = "this-node";
const THIS_NODE_NAME = "This Node";
const ELSEWHERE = "The Node cannot start a Session on another machine yet";

const REMOTE_STATE_WORDS: Readonly<Record<RemoteRecord["state"], string>> = {
  ["install_failed"]: "Install failed",
  installing: "Installing",
  ready: ELSEWHERE,
  ["remove_failed"]: "Removal failed",
  removed: "Removed",
  removing: "Removing",
};

const clockTime = (at: number) =>
  `${new Date(at).toISOString().slice(11, 16)} UTC`;

/** Why a Connection cannot take a new Session now; absent when it can. */
const connectionBlock = (
  connection: ConnectionRecord,
  now: number,
): string | undefined => {
  if (connection.state === "disabled") return "Account disabled";
  const until = Date.parse(connection.limitedUntil ?? "");
  return until > now ? `Usage limit until ${clockTime(until)}` : undefined;
};

/** Why the vendor CLI cannot run here, from `connection.detect`; absent when it can. */
const detectedBlock = (found: Detected | undefined): string | undefined => {
  if (found === undefined) return undefined;
  if (!found.binary.found) return "Not installed on this Node";
  if (found.auth === "none") return "Signed out";
  return found.executableApproved ? undefined : "Not approved on this Node";
};

/** The Connection a new Session of an executor uses: the system default when there is one, else the first enabled. */
const connectionFor = (
  id: string,
  sources: PickerSources,
  found: Detected | undefined,
): ConnectionRecord | undefined => {
  const own = sources.connections.filter(({ executor }) => executor === id);
  const system = own.find(
    ({ connectionId }) => connectionId === found?.connection?.connectionId,
  );
  return system ?? own.find(({ state }) => state === "enabled") ?? own[0];
};

/** Where the CLI stands with Maia, in the words and tone the CLI and Settings show. */
const statusOf = (
  found: Detected,
  connection: ConnectionRecord | undefined,
  blocked: string | undefined,
) =>
  EXECUTOR_READINESS[
    detectedReadinessOf(
      found,
      connection === undefined
        ? undefined
        : {
            signedOut: connection.usage?.unavailable?.reason === "signed_out",
            usable: blocked === undefined,
          },
    )
  ];

/** Where the executor's CLI stands, and why no new Session can start on it now. */
const standingOf = (
  found: Detected | undefined,
  connection: ConnectionRecord | undefined,
  now: number,
): Pick<PickerExecutorOffer, "status" | "unavailable"> => {
  const blocked =
    connection === undefined ? undefined : connectionBlock(connection, now);
  const unavailable =
    detectedBlock(found) ??
    (connection === undefined ? "No account set up" : blocked);
  return {
    ...(found === undefined
      ? {}
      : { status: statusOf(found, connection, blocked) }),
    ...(unavailable === undefined ? {} : { unavailable }),
  };
};

const vendorOffer = (
  id: string,
  sources: PickerSources,
): PickerExecutorOffer => {
  const found = sources.detected?.executors.find(
    ({ executor }) => executor === id,
  );
  const connection = connectionFor(id, sources, found);
  return {
    ...(sessionAcceptsModel(id) ? { anyModel: true as const } : {}),
    efforts: sessionEffortLevels(id),
    glyph: glyphOf(id),
    id,
    label: executorNameOf(id),
    models:
      connection === undefined
        ? []
        : (sources.models.get(connection.connectionId) ?? []),
    permissions: sessionPermissionModes(id),
    ...(connection === undefined
      ? {}
      : { connectionId: connection.connectionId }),
    ...standingOf(found, connection, sources.now),
  };
};

/** Every model the gateway accounts list, each once. */
const gatewayModels = (
  gateways: readonly ConnectionRecord[],
  models: PickerSources["models"],
) => [
  ...new Set(
    gateways.flatMap(({ connectionId }) => models.get(connectionId) ?? []),
  ),
];

/** The AI gateway accounts as one executor: their listed models, each once, run through the first usable account. */
const gatewayOffer = (
  sources: PickerSources,
): PickerExecutorOffer | undefined => {
  const gateways = sources.connections.filter(
    ({ executor }) => executor === GATEWAY_EXECUTOR,
  );
  if (gateways.length === 0) return undefined;
  const usable = gateways.find(
    (connection) => connectionBlock(connection, sources.now) === undefined,
  );
  const chosen = usable ?? gateways[0];
  if (chosen === undefined) return undefined;
  const blocked = connectionBlock(chosen, sources.now);
  return {
    connectionId: chosen.connectionId,
    connectionOnly: true,
    efforts: [],
    glyph: glyphOf(GATEWAY_EXECUTOR),
    id: GATEWAY_EXECUTOR,
    label: "AI gateway",
    models: gatewayModels(gateways, sources.models),
    ...(blocked === undefined ? {} : { unavailable: blocked }),
  };
};

/** A vendor executor shows when the Node finds its CLI or an account names it. */
const offeredVendors = (sources: PickerSources) =>
  VENDOR_EXECUTOR_IDS.filter(
    (id) =>
      sources.detected?.executors.some(
        ({ binary, executor }) => executor === id && binary.found,
      ) === true || sources.connections.some(({ executor }) => executor === id),
  );

const remoteMachine = (record: RemoteRecord): PickerMachineOffer => ({
  executors: record.executors
    .filter(({ state }) => state === "available")
    .map(({ executor }) => executor),
  id: record.name,
  load: 0,
  loadUnknown: true,
  name: record.name,
  online: record.state === "ready",
  reason: REMOTE_STATE_WORDS[record.state],
});

/** This Node's CPU load as the picker shows it: a share of its cores, or none known. */
export type ThisMachineLoad = {
  readonly load: number;
  readonly loadUnknown?: true;
};

/**
 * The offer with this Node's live CPU load in its machine entry; an offer
 * with no Machine section stays unchanged.
 */
export const withThisMachineLoad = (
  offer: PickerOffer,
  load: ThisMachineLoad,
): PickerOffer =>
  offer.machines === undefined
    ? offer
    : {
        ...offer,
        machines: offer.machines.map((machine) => {
          if (machine.id !== THIS_NODE) return machine;
          const { loadUnknown: _unknown, ...rest } = machine;
          return { ...rest, ...load };
        }),
      };

/**
 * The machines: this Node, then each registered machine, which a Session
 * cannot start on yet (`session.create` has no placement), so each says why.
 * A Node with no other machine offers no Machine section.
 */
const machinesOf = (
  sources: PickerSources,
  executors: readonly PickerExecutorOffer[],
): readonly PickerMachineOffer[] | undefined => {
  const others = (sources.remote?.nodes ?? []).filter(
    ({ state }) => state !== "removed",
  );
  if (others.length === 0) return undefined;
  return [
    {
      executors: executors
        .filter(
          ({ unavailable }) => unavailable !== "Not installed on this Node",
        )
        .map(({ id }) => id),
      id: THIS_NODE,
      load: 0,
      loadUnknown: true,
      name: THIS_NODE_NAME,
      online: true,
    },
    ...others.map(remoteMachine),
  ];
};

/**
 * What the picker offers, from the Node alone: each vendor executor that is
 * installed or has an account, with its effort levels and permission modes
 * from the protocol, its account's listed models, and why it cannot start
 * now; the AI gateway accounts; the machines; and new worktrees, which
 * `session.create` always takes. Nothing comes from sample data.
 */
export const pickerOfferOf = (sources: PickerSources): PickerOffer => {
  const gateway = gatewayOffer(sources);
  const executors = [
    ...offeredVendors(sources).map((id) => vendorOffer(id, sources)),
    ...(gateway === undefined ? [] : [gateway]),
  ];
  const machines = machinesOf(sources, executors);
  return {
    executors,
    ...(machines === undefined ? {} : { machines }),
    worktrees: true,
  };
};
