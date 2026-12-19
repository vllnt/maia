/**
 * The in-place switch that holds a Session's fence: the command ID of the
 * one switch that may stop the Session or commit through the fence, NULL
 * while no switch holds it. The stop revision keeps its own job, the stop
 * epoch that ends older launches; it never names an owner.
 */
export const migrationOneHundredFiftyEightSql = `
ALTER TABLE sessions ADD COLUMN switch_fence TEXT
  CHECK (switch_fence IS NULL OR length(switch_fence) > 0);
`;
