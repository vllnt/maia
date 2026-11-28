import { Clock, Effect, Option } from "effect";

import { type Fault, readNode } from "../../connection";
import type { LiveSource } from "../../host";
import type { PickerOffer } from "../../preview-shell/conversation/picker";

import { pickerOfferOf, type PickerSources } from "./offer";

import { listsModels } from "..";

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;
const AT_ONCE = 4;

const optional = <TValue, TFault, TContext>(
  read: Effect.Effect<TValue, TFault, TContext>,
) => read.pipe(Effect.option, Effect.map(Option.getOrUndefined));

/** The models one enabled gateway lists, or none when the Node does not answer (G05: vendor accounts list none). */
const modelsOf = (connectionId: string) =>
  optional(
    readNode((client, options) =>
      client.listConnectionModels({ connectionId }, options),
    ),
  ).pipe(
    Effect.map(
      (result) =>
        [connectionId, result?.models.map(({ id }) => id) ?? []] as const,
    ),
  );

/**
 * One read of everything the picker offers, with no waterfall: the
 * accounts, detection and machines go out together, then each account's
 * models. The picker needs the account list; it reads the rest where the
 * Node offers them, so a Node that refuses one still gives a picker.
 */
export const readPickerSources = Effect.gen(function* () {
  const [{ items: connections }, detected, remote] = yield* Effect.all(
    [
      readNode((client, options) =>
        client.listConnections({ limit: PAGE_SIZE }, options),
      ),
      optional(
        readNode((client, options) => client.detectConnections({}, options)),
      ),
      optional(
        readNode((client, options) => client.listRemoteNodes({}, options)),
      ),
    ],
    { concurrency: "unbounded" },
  );
  const listed = yield* Effect.forEach(
    connections.filter(listsModels),
    ({ connectionId }) => modelsOf(connectionId),
    { concurrency: AT_ONCE },
  );
  const now = yield* Clock.currentTimeMillis;
  return {
    connections,
    ...(detected === undefined ? {} : { detected }),
    models: new Map(listed.filter(([, ids]) => ids.length > 0)),
    now,
    ...(remote === undefined ? {} : { remote }),
  } satisfies PickerSources;
});

/** How long the picker's offer stands before it reads again: accounts and machines seldom change. */
export const PICKER_EVERY = "60 seconds";

/**
 * The picker's offer as one live source, read before anyone opens the
 * picker, so it opens and filters at once from what the page holds.
 */
export const pickerSource: LiveSource<PickerOffer, Fault> = {
  every: PICKER_EVERY,
  onDefect: "offline",
  read: readPickerSources.pipe(Effect.map(pickerOfferOf)),
};
