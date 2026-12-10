import {
  detectedReadinessOf,
  EXECUTOR_READINESS,
  executorAccountOf,
  type ExecutorReadiness,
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
  ConnectionModelsListResult,
  RemoteNodeListResult,
} from "@maiaos/sdk";

import type { PickerModelFacts } from "../../preview-shell";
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
/** One model as a Connection lists it. */
export type ListedModel = ConnectionModelsListResult["models"][number];

/** Everything the Node says that the picker offers, read in one go. */
export type PickerSources = {
  readonly connections: readonly ConnectionRecord[];
  /** `connection.detect`; absent when the Node refused or lacks it. */
  readonly detected?: ConnectionDetectResult;
  /** The models each Connection listed (`connection.models.list`), by Connection id. */
  readonly models: ReadonlyMap<string, readonly ListedModel[]>;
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

/** The statuses a new Session starts under: an update on offer does not stop one. */
const STARTABLE: ReadonlySet<ExecutorReadiness> = new Set([
  "ready",
  "update-available",
]);

/**
 * Where the executor's CLI stands, in the words and tone Settings and the
 * CLI show, and why no new Session can start on it now. An account that is
 * off says why: disabled, or until when its usage limit holds. Without
 * `connection.detect`, the account alone decides.
 */
const standingOf = (
  found: Detected | undefined,
  connection: ConnectionRecord | undefined,
  now: number,
): Pick<PickerExecutorOffer, "status" | "unavailable"> => {
  const blocked =
    connection === undefined ? undefined : connectionBlock(connection, now);
  if (found === undefined) {
    const unavailable =
      connection === undefined
        ? EXECUTOR_READINESS["no-account"].label
        : blocked;
    return unavailable === undefined ? {} : { unavailable };
  }
  const readiness = detectedReadinessOf(found, connection, now);
  const status = EXECUTOR_READINESS[readiness];
  if (STARTABLE.has(readiness)) return { status };
  return {
    status,
    unavailable:
      (readiness === "account-off" ? blocked : undefined) ?? status.label,
  };
};

/** The Node's name for a model and the efforts it takes, when it says any. */
const factsOf = ({
  defaultEffort,
  displayName,
  efforts,
}: ListedModel): PickerModelFacts | undefined =>
  displayName === undefined && efforts === undefined
    ? undefined
    : {
        ...(defaultEffort === undefined ? {} : { defaultEffort }),
        ...(efforts === undefined ? {} : { efforts }),
        ...(displayName === undefined ? {} : { name: displayName }),
      };

/**
 * The listed models' ids, each once in the order listed, and what the Node
 * says of them (the first list that names a model wins).
 */
const modelsOffer = (
  listed: readonly ListedModel[],
): Pick<PickerExecutorOffer, "modelFacts" | "models"> => {
  const facts = new Map<string, PickerModelFacts>();
  listed.forEach((model) => {
    const known = factsOf(model);
    if (known !== undefined && !facts.has(model.id)) facts.set(model.id, known);
  });
  return {
    ...(facts.size === 0 ? {} : { modelFacts: facts }),
    models: [...new Set(listed.map(({ id }) => id))],
  };
};

const vendorOffer = (
  id: string,
  sources: PickerSources,
): PickerExecutorOffer => {
  const found = sources.detected?.executors.find(
    ({ executor }) => executor === id,
  );
  const connection = executorAccountOf(
    found ?? { executor: id },
    sources.connections,
  );
  return {
    ...(sessionAcceptsModel(id) ? { anyModel: true as const } : {}),
    efforts: sessionEffortLevels(id),
    glyph: glyphOf(id),
    id,
    label: executorNameOf(id),
    ...modelsOffer(
      connection === undefined
        ? []
        : (sources.models.get(connection.connectionId) ?? []),
    ),
    permissions: sessionPermissionModes(id),
    ...(connection === undefined
      ? {}
      : { connectionId: connection.connectionId }),
    ...standingOf(found, connection, sources.now),
  };
};

const gatewayCatalog = (
  accounts: readonly { connectionId: string }[],
  catalogs: PickerSources["models"],
) => {
  const modelAccounts = new Map<string, string>();
  const models = accounts.flatMap(({ connectionId }) =>
    (catalogs.get(connectionId) ?? []).filter(({ id }) => {
      if (modelAccounts.has(id)) return false;
      modelAccounts.set(id, connectionId);
      return true;
    }),
  );
  return { modelAccounts, models };
};

/** One gateway tab. The first usable account serving each model owns that row. */
const gatewayOffer = (
  sources: PickerSources,
): PickerExecutorOffer | undefined => {
  const gateways = sources.connections.filter(
    ({ executor }) => executor === GATEWAY_EXECUTOR,
  );
  const usable = gateways.filter(
    (connection) => connectionBlock(connection, sources.now) === undefined,
  );
  const chosen = usable[0] ?? gateways[0];
  if (chosen === undefined) return undefined;
  const blocked = connectionBlock(chosen, sources.now);
  const { modelAccounts, models } = gatewayCatalog(
    blocked === undefined ? usable : [chosen],
    sources.models,
  );
  return {
    connectionId: chosen.connectionId,
    connectionOnly: true,
    efforts: [],
    glyph: glyphOf(GATEWAY_EXECUTOR),
    id: GATEWAY_EXECUTOR,
    label: "AI gateway",
    modelAccounts,
    ...modelsOffer(models),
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
    accountModels: new Map(
      sources.connections.map(({ connectionId }) => [
        connectionId,
        modelsOffer(sources.models.get(connectionId) ?? []),
      ]),
    ),
    executors,
    ...(machines === undefined ? {} : { machines }),
    worktrees: true,
  };
};
