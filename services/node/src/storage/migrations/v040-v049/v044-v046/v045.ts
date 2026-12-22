/**
 * Gateway Connections. A gateway is a `connections` row that a
 * `connection_gateways` row marks with its base URL; every projection reads
 * the kind from that marker. The v38 CHECK predates gateways and this
 * migration leaves the table alone, so a gateway row keeps
 * `executor = 'codex-cli'` as an inert placeholder that no projection
 * returns. Rebuilding a table that Sessions reference is possible: v86 does it
 * for `session_executor_bindings` by dropping and recreating the Session
 * admission triggers in the same transaction. The API key never reaches this database: it lives in an
 * owner-private file under the Connection's Maia-managed root.
 *
 * A Session on a gateway binds the executor it asked for and may fix a
 * model; a vendor account still binds its own executor and no model.
 */
/** The model a gateway Session fixed; fixtures that seed v39 bindings reuse it. */
export const sessionExecutorBindingModelSql = `
ALTER TABLE session_executor_bindings ADD COLUMN model TEXT CHECK (
  model IS NULL OR (
    length(model) BETWEEN 1 AND 256 AND model NOT GLOB '*[^A-Za-z0-9._:/@-]*'
  )
);
`;

/**
 * The URL's authority: the text after the scheme up to the first `/`. The
 * check mirrors the protocol's canonical-URL rule coarsely (printable, no
 * query, fragment or userinfo; http to localhost, 127.x or [::1]); the
 * protocol's `isGatewayBaseUrl` stays the precise guard.
 */
const authorityAfter = (offset: number): string =>
  `substr(substr(base_url, ${String(offset)}), 1, instr(substr(base_url, ${String(offset)}) || '/', '/') - 1)`;
const secureAuthority = authorityAfter("https://".length + 1);
const loopbackAuthority = authorityAfter("http://".length + 1);

export const migrationFortyFiveSql = `
CREATE TABLE connection_gateways (
  connection_id TEXT PRIMARY KEY NOT NULL
    REFERENCES connections(connection_id) ON DELETE RESTRICT,
  base_url TEXT NOT NULL CHECK (
    length(base_url) BETWEEN 9 AND 2048
    AND base_url NOT GLOB '*[^!-~]*'
    AND base_url NOT GLOB '*[?#]*'
    AND base_url NOT GLOB '*/'
    AND base_url NOT GLOB '*/v1'
    AND (
      (
        base_url GLOB 'https://*'
        AND ${secureAuthority} != ''
        AND ${secureAuthority} NOT GLOB '*@*'
      )
      OR (
        base_url GLOB 'http://*'
        AND (
          ${loopbackAuthority} = 'localhost'
          OR ${loopbackAuthority} = '[::1]'
          OR (
            ${loopbackAuthority} GLOB 'localhost:[0-9]*'
            AND ${loopbackAuthority} NOT GLOB 'localhost:*[^0-9]*'
          )
          OR (
            ${loopbackAuthority} GLOB '[[]::1]:[0-9]*'
            AND ${loopbackAuthority} NOT GLOB '[[]::1]:*[^0-9]*'
          )
          OR (
            ${loopbackAuthority} GLOB '127.[0-9]*'
            AND ${loopbackAuthority} NOT GLOB '*[^0-9.:]*'
          )
        )
      )
    )
  ),
  created_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TRIGGER connection_gateways_managed_row
BEFORE INSERT ON connection_gateways
WHEN NOT EXISTS (
  SELECT 1 FROM connections
  WHERE connection_id = NEW.connection_id
    AND config_root_kind = 'maia-managed' AND executor = 'codex-cli'
)
BEGIN SELECT RAISE(ABORT, 'a gateway needs its placeholder Maia-managed connection row'); END;
CREATE TRIGGER connection_gateways_immutable
BEFORE UPDATE ON connection_gateways
BEGIN SELECT RAISE(ABORT, 'a gateway base URL is immutable'); END;
CREATE TRIGGER connection_gateways_retained
BEFORE DELETE ON connection_gateways
BEGIN SELECT RAISE(ABORT, 'gateways are disabled, never deleted'); END;

${sessionExecutorBindingModelSql}
DROP TRIGGER session_executor_bindings_match_connection;
CREATE TRIGGER session_executor_bindings_match_connection
BEFORE INSERT ON session_executor_bindings
WHEN NOT (
  EXISTS (
    SELECT 1 FROM connection_gateways WHERE connection_id = NEW.connection_id
  )
  OR (
    NEW.model IS NULL AND EXISTS (
      SELECT 1 FROM connections
      WHERE connection_id = NEW.connection_id AND executor = NEW.executor
    )
  )
)
BEGIN SELECT RAISE(ABORT, 'Session executor binding does not match its connection'); END;
`;
