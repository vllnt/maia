/**
 * A gateway key by reference (PVL-1m). `key_env` names the Node environment
 * variable that holds a gateway's API key; the Node reads it at each launch
 * and keeps no copy. A row without it keeps its key in the secret store. The
 * name is the variable Maia reserves for gateway keys or one suffixed for a
 * second gateway; the protocol's `gatewayKeyEnvironmentEffectSchema` stays the
 * precise guard.
 */
export const migrationNinetyOneSql = `
ALTER TABLE connection_gateways ADD COLUMN key_env TEXT CHECK (
  key_env IS NULL OR (
    length(key_env) <= 64
    AND key_env GLOB 'MAIA_GATEWAY_API_KEY*'
    AND key_env NOT GLOB '*[^A-Z0-9_]*'
    AND substr(key_env, 21, 1) IN ('', '_')
  )
);
`;
