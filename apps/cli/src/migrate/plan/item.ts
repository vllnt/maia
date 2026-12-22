import { createHash } from "node:crypto";

import type {
  AgentsListParameters,
  AgentsListResult,
  ConnectionListParameters,
  ConnectionListResult,
  ConnectionModelsListParameters,
  ConnectionModelsListResult,
  DiscoverySessionsListParameters,
  DiscoverySessionsListResult,
  GoalShowParameters,
  GoalShowResult,
  MigrationPlanForecast,
  ProjectListResult,
  ProtocolError,
  ReceiptGetResult,
  RemoteNodeListParameters,
  RemoteNodeListResult,
  RoutineListParameters,
  RoutineListResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import type { OutputContext } from "../../command-line/emit/index.js";
import type { CliNodeCall, CliNodeEffect } from "../../local-node/index.js";
import { commandIdOf } from "../../routine/portable/index.js";
import { MIGRATION_SCHEMA } from "../format/index.js";

/**
 * What a plan needs of the CLI's context: the addressed Node and the reads a
 * plan sends, with no operation that changes a Node. The type stays structural,
 * which keeps this folder out of the command-tree cycle.
 */
export type PlanContext = OutputContext & {
  readonly dependencies: {
    readonly call?: CliNodeCall;
    readonly getReceipt?: (
      commandId: string,
    ) => CliNodeEffect<ReceiptGetResult>;
    readonly listAgents?: (
      input: AgentsListParameters,
    ) => CliNodeEffect<AgentsListResult>;
    readonly listConnectionModels?: (
      input: ConnectionModelsListParameters,
    ) => CliNodeEffect<ConnectionModelsListResult>;
    readonly listConnections?: (
      input: ConnectionListParameters,
    ) => CliNodeEffect<ConnectionListResult>;
    readonly listDiscoveredSessions?: (
      input: DiscoverySessionsListParameters,
    ) => CliNodeEffect<DiscoverySessionsListResult>;
    readonly listProjects?: (input: {
      readonly afterCursor: string;
      readonly limit: number;
    }) => CliNodeEffect<ProjectListResult>;
    readonly listRemoteNodes?: (
      input: RemoteNodeListParameters,
    ) => CliNodeEffect<RemoteNodeListResult>;
    readonly listRoutines?: (
      input: RoutineListParameters,
    ) => CliNodeEffect<RoutineListResult>;
    readonly readStatus?: () => Effect.Effect<
      NodeIdentity,
      unknown,
      SecureRandom.SecureRandom
    >;
    readonly showGoal?: (
      input: GoalShowParameters,
    ) => CliNodeEffect<GoalShowResult>;
  };
  readonly node?: string;
};

/** What a Node says of itself when a command connects: the id of its running instance and its profile. */
export type NodeIdentity = {
  readonly instanceId: string;
  readonly profile: string;
};

/** A plan's context with the origin its file names: a source id names an item within that origin. */
export type PlanScope = PlanContext & { readonly origin: string };

/**
 * What the plan forecasts for one item. `create`: the reads found no match
 * and the Node's create checks pass, so an apply would create it. `refuse`:
 * the Node's create checks refuse it now, with the code an apply would get,
 * one way to fix it and what it still needs; an apply reports it refused and
 * sends nothing. `exists`: the Node lists the record; `drift` marks a record
 * an earlier apply made that no longer holds what the file says, and
 * `paused` a routine the Node holds paused. `skip`: the
 * plan leaves the item out and says why; `unmatched` marks a skip that comes
 * from what the Node holds rather than from the file.
 */
export type Decision =
  | Refusal
  | { readonly action: "create" }
  | {
      readonly action: "exists";
      readonly drift?: true;
      readonly id: string;
      readonly matchedBy: "name" | "native-id" | "source-id";
      readonly paused?: true;
    }
  | {
      readonly action: "skip";
      readonly reason: string;
      readonly unmatched?: true;
    };

/** An interval shorter than the Node takes, raised to the shortest it takes: the minutes the file gives and the minutes the import uses. */
export type Clamp = {
  readonly everyMinutes: { readonly from: number; readonly to: number };
};

/**
 * One item of a plan. An apply uses the same command ID, so its receipt
 * marks the item as applied. `clamped`: the import raises a routine's
 * interval to the shortest the Node takes. `connectionId`: the Connection that serves
 * the model an agent names, which an apply binds the Agent to.
 */
export type PlanItem = Decision & {
  readonly clamped?: Clamp;
  readonly commandId?: string;
  readonly connectionId?: string;
  readonly contentHash: string;
  readonly sourceId: string;
};

/** A create the Node's checks refuse now: its code, its reason, one way to fix it and what it still needs. */
export type Refusal = Omit<
  Extract<MigrationPlanForecast, { forecast: "refuse" }>,
  "forecast"
> & { readonly action: "refuse" };

/** A read of the Node; a refusal ends the plan. */
export type Read<TValue> = Effect.Effect<
  TValue,
  ProtocolError,
  SecureRandom.SecureRandom
>;

type Identified = { readonly sourceId: string };

const missing = () => Effect.die(new Error("Missing migrate client."));

/** A Node read as a value. */
export const ask = <TValue>(
  effect: CliNodeEffect<TValue> | undefined,
): Read<TValue> =>
  Effect.flatMap(effect ?? missing(), (answer) =>
    answer.ok ? Effect.succeed(answer.value) : Effect.fail(answer.error),
  );

/** Every page of a list, in order. */
export const pages = <TItem>(
  read: (
    cursor?: string,
  ) => Read<{ readonly items: readonly TItem[]; readonly nextCursor?: string }>,
  cursor?: string,
): Read<readonly TItem[]> =>
  Effect.flatMap(read(cursor), ({ items, nextCursor }) =>
    nextCursor === undefined
      ? Effect.succeed(items)
      : Effect.map(pages(read, nextCursor), (rest) => [...items, ...rest]),
  );

/** Equal values with any key order: keys sort by code unit, the same under every locale. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, nested: unknown) =>
    typeof nested !== "object" || nested === null || Array.isArray(nested)
      ? nested
      : Object.fromEntries(
          Object.entries(nested).toSorted(([left], [right]) =>
            left < right ? -1 : 1,
          ),
        ),
  );

/** The SHA-256 of a value's canonical JSON. */
export const hashOf = (value: unknown): string =>
  `sha256:${createHash("sha256").update(canonical(value)).digest("hex")}`;

export const CREATE: Decision = { action: "create" };
export const skip = (reason: string): Decision => ({ action: "skip", reason });
/** A skip that comes from what the Node holds, not from the file: the Node holds a record the plan cannot tell apart from the item, or did not list everything. */
export const unmatched = (reason: string): Decision => ({
  action: "skip",
  reason,
  unmatched: true,
});
export const held = (
  id: string,
  matchedBy: "name" | "native-id",
): Decision => ({ action: "exists", id, matchedBy });
/** An item whose project or agent the plan skips cannot import either. */
const DEPENDENCY_SKIPPED = skip("The plan skips an item it refers to.");
/** Why the plan skips an item an earlier import made: the Node lists it no more, and the same command ID cannot make it again. */
export const GONE_REASON =
  "An earlier import made this item and the Node no longer lists it.";
const GONE = skip(GONE_REASON);

/**
 * A planned item as it stands on the Node. A receipt says what an earlier
 * apply made, not what the Node holds now: the match counts while the class's
 * own read lists that record, and `unlisted` takes its place when it does
 * not.
 */
export const listedIn =
  (ids: readonly string[], unlisted: Decision = GONE) =>
  (item: PlanItem): PlanItem => {
    if (item.action !== "exists" || item.matchedBy !== "source-id") return item;
    if (ids.includes(item.id)) return item;
    const { commandId, contentHash, sourceId } = item;
    return { ...unlisted, commandId, contentHash, sourceId };
  };

/** The plan item a reference names. */
export const named = (
  items: readonly PlanItem[],
  sourceId: string | undefined,
): PlanItem | undefined => items.find((item) => item.sourceId === sourceId);

/** The Node's record of a planned item; undefined while an apply still has to create it. */
export const idOf = (item: PlanItem | undefined): string | undefined =>
  item?.action === "exists" ? item.id : undefined;

/** What an earlier apply of a command ID made, from its receipt; empty when the Node holds no receipt. */
const appliedBy = (
  context: PlanContext,
  commandId: string,
): Read<readonly string[]> =>
  Effect.flatMap(
    context.dependencies.getReceipt?.(commandId) ?? missing(),
    (answer) => {
      if (answer.ok) return Effect.succeed([answer.value.receipt.target.id]);
      return answer.error.code === "resource_not_found"
        ? Effect.succeed([])
        : Effect.fail(answer.error);
    },
  );

/** The command ID of one item: from the file's origin, the class and the source id alone. */
export const migrationCommandId = (
  origin: string,
  kind: string,
  sourceId: string,
) => commandIdOf({ class: kind, origin, schema: MIGRATION_SCHEMA, sourceId });

/** What an earlier apply's receipt makes of an item: a match, with `drift` when its record no longer holds the item. */
const receiptMatch = (holds: boolean, id: string): Decision => ({
  action: "exists",
  ...(holds ? {} : { drift: true }),
  id,
  matchedBy: "source-id",
});

/** Whether the record a receipt names still holds the item: `decide` finds that same record. */
const sameRecord =
  <TItem>(decide: (item: TItem, commandId: string) => Decision) =>
  (item: TItem, id: string, commandId: string): boolean => {
    const again = decide(item, commandId);
    return again.action === "exists" && again.id === id;
  };

/**
 * Plans the items of one importable class. The source id names an item: the
 * command ID derives from the file's origin, the class and that id alone, so
 * the receipt of an earlier apply is the match, which the caller then checks
 * with `listedIn`. `holds` says whether that record still holds the item, by
 * default when `decide` finds the same record; the plan marks one that does
 * not with `drift`. Without a receipt, `decide` compares the item with what the Node
 * holds. The plan skips an item that refers to an item it skips (`blocked`),
 * whatever its receipt says.
 */
export const planned = <TItem extends Identified>(
  context: PlanScope,
  [kind, items, blocked = () => false, holds]: readonly [
    kind: string,
    items: readonly TItem[],
    blocked?: (item: TItem) => boolean,
    holds?: (item: TItem, id: string, commandId: string) => boolean,
  ],
  decide: (item: TItem, commandId: string) => Decision,
): Read<readonly PlanItem[]> =>
  Effect.forEach(items, (item) => {
    const { sourceId } = item;
    const commandId = migrationCommandId(context.origin, kind, sourceId);
    const decisionOf = (id: string | undefined): Decision => {
      if (blocked(item)) return DEPENDENCY_SKIPPED;
      if (id === undefined) return decide(item, commandId);
      const same = holds ?? sameRecord(decide);
      return receiptMatch(same(item, id, commandId), id);
    };
    return Effect.map(appliedBy(context, commandId), ([id]): PlanItem => ({
      ...decisionOf(id),
      commandId,
      contentHash: hashOf(item),
      sourceId,
    }));
  });

/** An item of a class no operation imports yet: listed with its hash and the reason, never created. */
export const unsupported = (
  sourceId: string,
  content: unknown,
  reason: string,
): PlanItem => ({ ...skip(reason), contentHash: hashOf(content), sourceId });
