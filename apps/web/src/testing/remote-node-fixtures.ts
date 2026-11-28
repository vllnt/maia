import { REMOTE_NODE_SCHEMA_VERSION } from "@maiaos/protocol";

const AT = "2026-11-24T08:00:00.000Z";

/**
 * A registered machine as `node.remote.list` answers it, with the fields a
 * test sets on top; decode the list with `remoteNodeListResultSchema`.
 */
export const remoteNodeRecord = (
  name: string,
  state: string,
  fields: object = {},
) => ({
  createdAt: AT,
  executors: [],
  host: name,
  launcherPath: "/home/maia/.local/bin/maia",
  name,
  origin: "registered",
  profile: "default",
  revision: "1",
  schemaVersion: REMOTE_NODE_SCHEMA_VERSION,
  state,
  updatedAt: AT,
  ...fields,
});
