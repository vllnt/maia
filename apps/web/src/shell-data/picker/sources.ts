import { Clock, Effect, Option, Ref } from "effect";

import { type Fault, readNode } from "../../connection";
import type { LiveSource } from "../../host";
import type { PickerOffer } from "../../preview-shell/conversation/picker";

import { type ListedModel, pickerOfferOf, type PickerSources } from "./offer";

import { listsModels } from "..";

/** The models each account listed, by Connection id. */
type Listed = ReadonlyMap<string, readonly ListedModel[]>;

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;
const AT_ONCE = 4;

const optional = <TValue, TFault, TContext>(
  read: Effect.Effect<TValue, TFault, TContext>,
) => read.pipe(Effect.option, Effect.map(Option.getOrUndefined));

/** The models one enabled account lists, or none when the Node does not answer. */
const modelsOf = (connectionId: string) =>
  optional(
    readNode((client, options) =>
      client.listConnectionModels({ connectionId }, options),
    ),
  ).pipe(Effect.map((result) => [connectionId, result?.models ?? []] as const));

/**
 * The models of each account the page has not read yet: a model list costs
 * the Node a gateway request or a vendor CLI start, so the page reads each
 * account's once and keeps it in `known`.
 */
const readModels = (
  known: Ref.Ref<Listed>,
  connections: PickerSources["connections"],
) =>
  Effect.gen(function* () {
    const before = yield* Ref.get(known);
    const listed = yield* Effect.forEach(
      connections.filter(
        (connection) =>
          listsModels(connection) && !before.has(connection.connectionId),
      ),
      ({ connectionId }) => modelsOf(connectionId),
      { concurrency: AT_ONCE },
    );
    return yield* Ref.updateAndGet(
      known,
      (current) => new Map([...current, ...listed]),
    );
  });

/**
 * One read of everything the picker offers, with no waterfall: the
 * accounts, detection and machines go out together, then the models of each
 * account the page has not read yet. The picker needs the account list; it
 * reads the rest where the Node offers them, so a Node that refuses one
 * still gives a picker.
 */
export const readPickerSources = (known: Ref.Ref<Listed>) =>
  Effect.gen(function* () {
    const [{ items: connections }, detected, remote] = yield* Effect.all(
      [
        readNode((client, options) =>
          client.listConnections({ limit: PAGE_SIZE }, options),
        ),
        optional(
          readNode((client, options) =>
            client.detectConnections({ upkeep: true }, options),
          ),
        ),
        optional(
          readNode((client, options) => client.listRemoteNodes({}, options)),
        ),
      ],
      { concurrency: "unbounded" },
    );
    const models = yield* readModels(known, connections);
    const now = yield* Clock.currentTimeMillis;
    return {
      connections,
      ...(detected === undefined ? {} : { detected }),
      models: new Map([...models].filter(([, ids]) => ids.length > 0)),
      now,
      ...(remote === undefined ? {} : { remote }),
    } satisfies PickerSources;
  });

/** How long the picker's offer stands before it reads again: accounts and machines seldom change. */
export const PICKER_EVERY = "60 seconds";

/**
 * The picker's offer as one live source, read before anyone opens the
 * picker, so it opens and filters at once from what the page holds. Each
 * page makes its own, which keeps the model lists that page read.
 */
export const makePickerSource = (): LiveSource<PickerOffer, Fault> => {
  const known = Ref.makeUnsafe<Listed>(new Map());
  return {
    every: PICKER_EVERY,
    onDefect: "offline",
    read: readPickerSources(known).pipe(Effect.map(pickerOfferOf)),
  };
};
