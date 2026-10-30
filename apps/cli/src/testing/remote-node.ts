import type { RemoteNodeRecord } from "@maiaos/sdk";

/** A registered remote Node as `node.remote.list` reports it; `ready` unless an override says otherwise. */
export const registeredNode = (
  name: string,
  overrides: Partial<RemoteNodeRecord> = {},
): RemoteNodeRecord => ({
  createdAt: "2026-10-02T12:00:00.000Z",
  executors: [],
  host: `ubuntu@${name}`,
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0-nightly.20261023.1",
  name,
  profile: "default",
  releaseId: "0.1.0-nightly.20261023.1-abcdefabcdef",
  revision: "1",
  root: "/home/u/.maia",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  unitName: "maia-node-default.service",
  updatedAt: "2026-10-02T12:00:00.000Z",
  ...overrides,
});
