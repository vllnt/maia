import type { CliDependencies, CliDependencyResolver } from "../../../index.js";

import { type Fleet, fleetOf } from "./fleet.js";
import { node } from "./nodes.js";
import { at, type Options, pairedGate, record, reply } from "./records.js";

/** The client's own paired Nodes, the same list whichever Node it addresses. */
const listPairedNodes = (fleet: Fleet) => () =>
  reply(
    Object.entries(fleet.paired).map(([name, role]) => ({
      clientId: `client_${name}`,
      expiresAt: at,
      name,
      origin: "http://192.0.2.10:7443",
      pairingId: `pairing_${name}`,
      role,
    })),
  );

const resolverOf =
  (fleet: Fleet): CliDependencyResolver =>
  (_profile, remote) => {
    const name = remote?.name ?? "local";
    const role = fleet.paired[name];
    const dependencies =
      role === undefined
        ? node(fleet, name)
        : pairedGate({
            calls: fleet.calls,
            dependencies: node(fleet, name),
            name,
            role,
          });
    return {
      ...dependencies,
      listPairedNodes: listPairedNodes(fleet),
      listRemoteNodes: () =>
        reply({
          method: "node.remote.list",
          nodes: fleet.paired.worker === undefined ? [record("worker")] : [],
        }),
    } as CliDependencies;
  };

/**
 * Two deterministic Nodes, `local` and the registered `worker`. `calls`
 * names every request as `<node> <operation>`; a create or a note replays by
 * command ID as the real Node does.
 */
export const world = (options: Options = {}) => {
  const fleet = fleetOf(options);
  return {
    archived: fleet.archived,
    calls: fleet.calls,
    created: fleet.created,
    creates: fleet.creates,
    live: fleet.live,
    notes: fleet.notes,
    peak: () => fleet.peak,
    planned: fleet.planned,
    prompts: fleet.prompts,
    recorded: fleet.recorded,
    resolver: resolverOf(fleet),
  };
};
