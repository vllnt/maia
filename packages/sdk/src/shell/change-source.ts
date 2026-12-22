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
} from "./relay/index.js";
import type { ShellNodeTarget } from "./transport/index.js";

/**
 * The `NodeChangeSource` of a page that a native shell hosts: Node changes
 * over the shell's `observe.events` relay and one Session's items over its
 * `session.attach` relay. The shell names each relay's subscriptions by a
 * prefix of its own, so each stream draws its IDs under that prefix. A
 * subscription the shell refuses fails its stream with the shell's reason as
 * the error's code.
 *
 * @param shell - The host's command call, the opener of the channel the
 *   shell sends frames on, and the Node it reaches (the shell's active Node
 *   when absent).
 * @param nextId - Fresh IDs, one per subscription: the prefix, `_`, then letters and digits.
 * @returns The live sources of the shell's Node.
 * @example
 * const source = createShellNodeChangeSource({ invoke, openChannel }, nextId);
 * const changes = source.watchNodeChanges(instanceId);
 */
export const createShellNodeChangeSource = (
  {
    invoke,
    openChannel,
    target,
  }: {
    readonly invoke: ShellStreamInvoke;
    readonly openChannel: ShellChannelOpener;
    readonly target?: ShellNodeTarget;
  },
  nextId: (prefix: "attach" | "observation") => Effect.Effect<string>,
): NodeChangeSource => {
  const relays = {
    changes: createShellStreamRelay(invoke, openChannel, target),
    session: createShellSessionRelay(invoke, openChannel, target),
  };
  const changes = makeNodeChangeSource(relays, () => nextId("observation"));
  const session = makeNodeChangeSource(relays, () => nextId("attach"));
  return {
    watchNodeChanges: changes.watchNodeChanges,
    watchSession: session.watchSession,
  };
};
