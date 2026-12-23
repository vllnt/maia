/**
 * Read probes get their own permit bound (D-372). Until now one trigger
 * aborted the ninth unsettled permit of an authorization revision whatever
 * its owner kind, so eight running Sessions left no permit for the probe a
 * transcript read launches. The trigger now bounds each owner kind at eight
 * and keeps a total of sixteen as its last line: the table admits two owner
 * kinds per integration at most, and its NOT NULL and CHECK on `owner_kind`
 * abort any other value before this count matters. No row and no index
 * changes.
 */
export const migrationOneHundredThirteenSql = `
DROP TRIGGER integration_authorization_permit_unsettled_limit_insert;

CREATE TRIGGER integration_authorization_permit_unsettled_limit_insert
BEFORE INSERT ON integration_authorization_permits
WHEN NEW.state IN ('issued', 'dispatching', 'started')
BEGIN
  SELECT CASE
    WHEN (
      SELECT COUNT(*)
      FROM integration_authorization_permits
      WHERE authorization_revision = NEW.authorization_revision
        AND owner_kind IS NEW.owner_kind
        AND state IN ('issued', 'dispatching', 'started')
    ) >= 8
    OR (
      SELECT COUNT(*)
      FROM integration_authorization_permits
      WHERE authorization_revision = NEW.authorization_revision
        AND state IN ('issued', 'dispatching', 'started')
    ) >= 16
    THEN RAISE(ABORT, 'integration authorization permit saturation')
  END;
END;
`;
