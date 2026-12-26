/**
 * A system-default account that reaches a custom endpoint through the CLI's
 * own config (SELF-0). `endpoint_host` keeps the endpoint's host and port as
 * `maia setup` detected it; the CLI's config keeps the base URL and the
 * credential helper, which the CLI runs itself. No column holds a helper
 * command or a key. The protocol's `connectionEndpointHostEffectSchema` stays
 * the precise guard.
 */
export const migrationOneHundredTwentyOneSql = `
ALTER TABLE connections ADD COLUMN endpoint_host TEXT CHECK (
  endpoint_host IS NULL OR (
    config_root_kind = 'system-default'
    AND length(endpoint_host) BETWEEN 1 AND 260
    AND endpoint_host NOT GLOB '*[^]A-Za-z0-9.:[-]*'
  )
);
`;
