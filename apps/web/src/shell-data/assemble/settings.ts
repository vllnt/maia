import {
  PAIRING_AGGREGATE_TYPE,
  WEBHOOK_AGGREGATE_TYPE,
} from "@maiaos/protocol";
import type {
  ConnectionDetectResult,
  ConnectionListResult,
  ConnectionUsageShowResult,
  InvocationContextShowResult,
  LocalNodeStatusResult,
  NodeUpdateCheckResult,
  NodeUpdatePolicyGetResult,
  PairingShowResult,
  ReachShowResult,
  WebhooksListResult,
} from "@maiaos/sdk";
import { Effect, Option } from "effect";

import {
  concerns,
  followChanges,
  type Interest,
  readNode,
} from "../../connection";
import type { LiveSource } from "../../host";
import type {
  ConnectionRecord,
  ConnectionUsage,
  DetectedCli,
  NamedEntry,
  SectionCounts,
  SettingsData,
  UpdateCheck,
  WebhookEntry,
} from "../../preview-shell/settings";
import { signInOf } from "../cli-sign-in";
import { executorRowsOf } from "../onboarding";
import { glyphOf } from "../rows";

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;

/**
 * The records Settings shows: the Node's own (updater policy and pause, the
 * private listener), paired devices, provider accounts and webhooks.
 */
export const SETTINGS_INTEREST: Interest = {
  types: ["node", PAIRING_AGGREGATE_TYPE, "connection", WEBHOOK_AGGREGATE_TYPE],
};

const { every, wake } = followChanges(SETTINGS_INTEREST, "30 seconds");

/**
 * How Settings follows the Node while a Settings page is open: again at each
 * change of what it shows, and every 30 seconds besides, which also catches
 * what no record announces (the Node's status, a release found).
 */
export const SETTINGS_PACE: Pick<
  LiveSource<unknown, unknown>,
  "every" | "wake"
> = { every, wake };

/** Whether a change concerns Settings. */
export const concernsSettings = concerns(SETTINGS_INTEREST);

/**
 * What one read of the Node's settings gave. Each answer the Node refused or
 * does not offer is `None`, and the sections that need it say so.
 */
export type SettingsReading = {
  readonly check: Option.Option<NodeUpdateCheckResult>;
  readonly connections: Option.Option<ConnectionListResult["items"]>;
  readonly context: Option.Option<InvocationContextShowResult>;
  readonly detected: Option.Option<ConnectionDetectResult>;
  readonly node: Option.Option<LocalNodeStatusResult>;
  readonly pairings: Option.Option<PairingShowResult["pairings"]>;
  readonly policy: Option.Option<NodeUpdatePolicyGetResult>;
  readonly reach: Option.Option<ReachShowResult>;
  readonly webhooks: Option.Option<WebhooksListResult["items"]>;
};

/** A read the Node may refuse or not offer: `None` then. */
const optional = <TValue, TFault, TContext>(
  read: Effect.Effect<TValue, TFault, TContext>,
) => Effect.option(read);

/**
 * The Node's settings: who signed the page in, the Node, its private network
 * listener, the paired devices, the updater, the provider accounts and the
 * outbound webhooks. The
 * reads run side by side, never one after another, and a refusal leaves its
 * own place empty.
 */
export const readSettings = Effect.all(
  {
    check: optional(
      readNode((client, options) => client.checkNodeUpdate(options)),
    ),
    connections: optional(
      readNode((client, options) =>
        client.listConnections({ limit: PAGE_SIZE }, options),
      ).pipe(Effect.map(({ items }) => items)),
    ),
    context: optional(
      readNode((client, options) => client.showCurrentContext({}, options)),
    ),
    detected: optional(
      readNode((client, options) =>
        client.detectConnections({ upkeep: true }, options),
      ),
    ),
    node: optional(readNode((client, options) => client.status(options))),
    pairings: optional(
      readNode((client, options) => client.showPairings(options)).pipe(
        Effect.map(({ pairings }) => pairings),
      ),
    ),
    policy: optional(
      readNode((client, options) => client.getNodeUpdatePolicy(options)),
    ),
    reach: optional(readNode((client, options) => client.showReach(options))),
    webhooks: optional(
      readNode((client, options) =>
        client.listWebhooks({ limit: PAGE_SIZE }, options),
      ).pipe(Effect.map(({ items }) => items)),
    ),
  },
  { concurrency: "unbounded" },
).pipe(Effect.map((parts): SettingsReading => parts));

/**
 * The counts Settings shows for the Agents and Routines screens, from the
 * Workspace's lists; an unread list stays absent so Settings shows "Not
 * counted on this page" instead of zero.
 */
export const sectionCountsOf = (
  agents?: readonly unknown[],
  routines?: { readonly routines: readonly unknown[] },
): SectionCounts => ({
  ...(agents === undefined ? {} : { agents: agents.length }),
  ...(routines === undefined ? {} : { routines: routines.routines.length }),
});

/** What the shell's snapshot already knows that Settings shows beside its own reads. */
export type SettingsBase = {
  readonly counts: SectionCounts;
  /** The clock of the last read, in milliseconds. */
  readonly now: number;
  readonly projects: readonly NamedEntry[];
  /** The accounts' last usage (`connection.usage.show`), when the snapshot read it. */
  readonly usage?: readonly ConnectionUsageShowResult[];
  readonly workspaceId: string;
  readonly workspaces: readonly NamedEntry[];
};

type Connection = ConnectionListResult["items"][number];
type Usage = NonNullable<Connection["usage"]>;
type Unavailable = NonNullable<Usage["unavailable"]>;

/** The Node's reason an account's usage is unknown, in the shell's words. */
const reasonOf = ({
  reason,
}: Unavailable): NonNullable<ConnectionUsage["unavailable"]>["reason"] => {
  if (reason === "probe_failed") return "probeFailed";
  return reason === "signed_out" ? "signedOut" : "unsupported";
};

/** An account's last usage as Settings shows it: the quota windows, no cost. */
const usageOf = ({
  account,
  checkedAt,
  unavailable,
  windows,
}: Usage): ConnectionUsage => ({
  ...(account === undefined ? {} : { account }),
  checkedAt,
  ...(unavailable === undefined
    ? {}
    : {
        unavailable: {
          ...(unavailable.message === undefined
            ? {}
            : { message: unavailable.message }),
          reason: reasonOf(unavailable),
        },
      }),
  windows,
});

/** One account as Settings lists it, with the usage the Node last read for it. */
const connectionOf = (
  connection: Connection,
  usage: readonly ConnectionUsageShowResult[],
): ConnectionRecord => {
  const {
    connectionId,
    executor,
    limitedUntil,
    maxConcurrentSessions,
    name,
    state,
    usage: listed,
  } = connection;
  const last =
    usage.find((entry) => entry.connection.connectionId === connectionId)
      ?.connection.usage ?? listed;
  return {
    connectionId,
    ...(executor === "gateway"
      ? { executor: "gateway" as const }
      : { executor: glyphOf(executor), executorId: executor }),
    ...(limitedUntil === undefined || limitedUntil === null
      ? {}
      : { limitedUntil }),
    maxConcurrentSessions,
    name,
    state,
    ...(last === undefined ? {} : { usage: usageOf(last) }),
  };
};

/** The updater's last finding and its policy, as Settings › Node shows them. */
const updateOf = (
  { available, channel, checkedAt, current, paused }: NodeUpdateCheckResult,
  { value }: NodeUpdatePolicyGetResult,
): UpdateCheck => ({
  ...(available === null ? {} : { available }),
  channel,
  ...(checkedAt === null ? {} : { checkedAt }),
  current,
  paused: paused !== null,
  policy: value,
});

/** A part of Settings: present when the Node gave what it needs, absent otherwise. */
const part = <TKey extends string, TValue>(
  key: TKey,
  value: Option.Option<TValue>,
): Partial<Record<TKey, TValue>> =>
  Option.match(value, {
    onNone: () => ({}),
    onSome: (some) => ({ [key]: some }) as Record<TKey, TValue>,
  });

/** Who signed the page in, as Settings › Account shows it. */
const contextOf = ({
  actorId,
  deviceId,
  expiresAt,
  issuedAt,
  nodeId,
  principal,
}: InvocationContextShowResult): NonNullable<SettingsData["context"]> => ({
  actorId,
  ...(deviceId === undefined ? {} : { deviceId }),
  ...(expiresAt === undefined ? {} : { expiresAt }),
  ...(issuedAt === undefined ? {} : { issuedAt }),
  ...(nodeId === undefined ? {} : { nodeId }),
  principal,
});

/** The Node's own status, as Settings › Node shows it. */
const nodeOf = ({
  admissionCaps,
  executorHost,
  hostAuthority,
  instanceId,
  lifecycle,
  profile,
  startedAt,
  storage,
  version,
}: LocalNodeStatusResult): NonNullable<SettingsData["node"]> => ({
  ...(admissionCaps === undefined
    ? {}
    : {
        admissionCaps: {
          maximumActiveSessions: admissionCaps.maximumActiveSessions,
        },
      }),
  ...(executorHost === undefined ? {} : { executorHost }),
  ...(hostAuthority === undefined ? {} : { hostAuthority }),
  instanceId,
  lifecycle,
  profile,
  startedAt,
  storage,
  ...(version === undefined ? {} : { version }),
});

/** The private network listener, as Settings › Node shows it. */
const reachOf = ({
  bind,
  code,
  state,
}: ReachShowResult): NonNullable<SettingsData["reach"]> => ({
  ...(bind === undefined ? {} : { bind }),
  ...(code === undefined ? {} : { code }),
  state,
});

/** The webhooks that still post, as Settings › Webhooks lists them; the page leaves out a removed one. */
const webhooksOf = (
  items: WebhooksListResult["items"],
): readonly WebhookEntry[] =>
  items
    .filter(({ state }) => state === "active")
    .map(({ id, lastErrorClass, spec }) => ({
      events: spec.events,
      id,
      ...(lastErrorClass === undefined ? {} : { lastErrorClass }),
      url: spec.url,
    }));

type DetectedExecutor = ConnectionDetectResult["executors"][number];

/** What a CLI's row offers: install a missing one, update one whose upkeep proposes a newer release. */
export const cliChangeOf = (
  found?: DetectedExecutor,
): DetectedCli["change"] => {
  if (found === undefined) return undefined;
  if (!found.binary.found) return "install";
  return found.upkeep?.proposal?.kind === "update-available"
    ? "update"
    : undefined;
};

/**
 * The installed CLI and the person's own login as `connection.detect`
 * found them; Maia reads them and never changes them.
 */
export const existingOf = (
  found?: DetectedExecutor,
): DetectedCli["existing"] => {
  if (!found?.binary.found) return undefined;
  const login = {
    ["custom-endpoint"]: "custom-endpoint",
    none: "signed-out",
    unknown: "unknown",
    ["vendor-login"]: "signed-in",
  } as const;
  return {
    ...(found.connection === undefined
      ? {}
      : { account: found.connection.name }),
    ...(found.endpoint === undefined ? {} : { host: found.endpoint.host }),
    ...(found.accountKind === undefined ? {} : { kind: found.accountKind }),
    login: login[found.auth],
    path: found.binary.path,
  };
};

/** Each CLI the Node detected, with its status read against the account its Sessions run on. */
const clisOf = (
  detected: ConnectionDetectResult,
  connections: ConnectionListResult["items"],
  now: number,
): NonNullable<SettingsData["clis"]> =>
  executorRowsOf(detected, connections, now).map(
    ({ executorId, installed, label, readiness, version }) => {
      const found = detected.executors.find(
        ({ executor }) => executor === executorId,
      );
      const change = cliChangeOf(found);
      const existing = existingOf(found);
      const signIn = signInOf(
        executorId,
        installed,
        new Set(connections.map(({ name }) => name)),
      );
      return {
        ...(change === undefined ? {} : { change }),
        executorId,
        ...(existing === undefined ? {} : { existing }),
        kind: glyphOf(executorId),
        name: label,
        readiness,
        ...(signIn === undefined ? {} : { signIn }),
        ...(version === undefined ? {} : { version }),
      };
    },
  );

/** The lists Settings shows: the CLIs, the provider accounts with their last usage, and the webhooks. */
const listsOf = (
  { connections, detected, webhooks }: SettingsReading,
  usage: readonly ConnectionUsageShowResult[],
  now: number,
) => ({
  ...part(
    "clis",
    Option.zipWith(detected, connections, (found, all) =>
      clisOf(found, all, now),
    ),
  ),
  ...part(
    "connections",
    connections.pipe(
      Option.map((all) => all.map((one) => connectionOf(one, usage))),
    ),
  ),
  ...part("webhooks", webhooks.pipe(Option.map(webhooksOf))),
});

/**
 * Settings from one read of the Node and the shell's snapshot. A part the
 * Node did not give stays absent, never filled in: the sections that need
 * it say the Node does not offer it.
 */
export const settingsDataOf = (
  reading: SettingsReading,
  { usage = [], ...base }: SettingsBase,
): SettingsData => {
  const { check, context, node, pairings, policy, reach } = reading;
  return {
    ...base,
    ...listsOf(reading, usage, base.now),
    ...part("context", context.pipe(Option.map(contextOf))),
    ...part("node", node.pipe(Option.map(nodeOf))),
    ...part("pairings", pairings),
    ...part("reach", reach.pipe(Option.map(reachOf))),
    // The page's own choice, not the Node's: Settings starts it off.
    remembered: false,
    ...part("update", Option.zipWith(check, policy, updateOf)),
  };
};
