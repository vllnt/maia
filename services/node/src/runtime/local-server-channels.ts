import { resolveLocalNodeControlEndpointAddress } from "@maiaos/local-ipc";
import {
  LOCAL_NODE_MAX_CONNECTIONS,
  type LocalNodeRequestChannel,
  localNodeRequestChannel,
  type LocalNodeRequestPayload,
} from "@maiaos/protocol";

import type { ResolvedProfilePaths } from "./profile-paths.js";

const CONTROL_CHANNEL_MAX_CONNECTIONS = 2;

export type LocalServerChannel = LocalNodeRequestChannel;

export type LocalServerChannelDefinition = {
  readonly address: string;
  readonly channel: LocalServerChannel;
  readonly maxConnections: number;
};

export const acceptsLocalServerRequest = (
  channel: LocalServerChannel,
  request: LocalNodeRequestPayload,
): boolean =>
  channel === "ordinary" || localNodeRequestChannel(request) === "control";

export const localServerChannelDefinitions = (
  paths: ResolvedProfilePaths,
): readonly [LocalServerChannelDefinition, LocalServerChannelDefinition] => [
  {
    address: paths.endpointAddress,
    channel: "ordinary",
    maxConnections: LOCAL_NODE_MAX_CONNECTIONS,
  },
  {
    address: resolveLocalNodeControlEndpointAddress({
      endpointAddress: paths.endpointAddress,
      runtimeDirectory: paths.runtimeDirectory,
      transport: paths.transport,
    }),
    channel: "control",
    maxConnections: CONTROL_CHANNEL_MAX_CONNECTIONS,
  },
];
