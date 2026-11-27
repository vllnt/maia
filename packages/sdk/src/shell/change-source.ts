import type * as Effect from "effect/Effect";

import {
  makeNodeChangeSource,
  type NodeChangeSource,
} from "../node-changes/effect.js";

import {
  createShellSessionRelay,
  createShellStreamRelay,
  type ShellChannelOpener,
  type ShellStreamInvoke,
} from "./relay.js";

/**
 * The `NodeChangeSource` of a page that a native shell hosts: Node changes
 * over the shell's `observe.events` relay and one Session's items over its
 * `session.attach` relay. The shell names each relay's subscriptions by a
 * prefix of its own, so each stream draws its IDs under that prefix.
 *
 * @param invoke - The host's command call.
 * @param openChannel - Opens the channel the shell sends frames on.
 * @param nextId - Fresh IDs, one per subscription: the prefix, `_`, then letters and digits.
 * @returns The live sources of the shell's Node.
 * @example
 * const source = createShellNodeChangeSource(invoke, openChannel, nextId);
 * const changes = source.watchNodeChanges(instanceId);
 */
export const createShellNodeChangeSource = (
  invoke: ShellStreamInvoke,
  openChannel: ShellChannelOpener,
  nextId: (prefix: "attach" | "observation") => Effect.Effect<string>,
): NodeChangeSource => {
  const relays = {
    changes: createShellStreamRelay(invoke, openChannel),
    session: createShellSessionRelay(invoke, openChannel),
  };
  return {
    watchNodeChanges: makeNodeChangeSource(relays, () => nextId("observation"))
      .watchNodeChanges,
    watchSession: makeNodeChangeSource(relays, () => nextId("attach"))
      .watchSession,
  };
};
