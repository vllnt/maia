import { grantTestConnection } from "../../../../testing/access/index.js";
import { sessionTestRecordedAt } from "../../../../testing/database/index.js";

/** The raw test database that the connection grant helper takes. */
type TestDatabase = Parameters<typeof grantTestConnection>[0];

/** The gateway account each test Node also holds; a gateway serves any executor the request names. */
export const GATEWAY_ID = "connection_gateway";

export const seedGateway = (
  database: TestDatabase,
  projectId: string,
): void => {
  database
    .prepare(
      `INSERT INTO connections(connection_id, name, executor, config_root_kind,
        config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
       VALUES (?, 'gateway', 'codex-cli', 'maia-managed', '/accounts/gateway', 'enabled', 4, 1, ?, ?)`,
    )
    .run(GATEWAY_ID, sessionTestRecordedAt, sessionTestRecordedAt);
  database
    .prepare(
      "INSERT INTO connection_gateways(connection_id, base_url, created_at) VALUES (?, 'https://gateway.example.com', ?)",
    )
    .run(GATEWAY_ID, sessionTestRecordedAt);
  grantTestConnection(database, GATEWAY_ID, { id: projectId, kind: "project" });
};
