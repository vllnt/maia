import {
  migrationOneHundredSixtyOneSql,
  migrationOneHundredSixtySql,
} from "../../migrations/v160-v169/index.js";

import { migrationChecksum } from "./checksum.js";

/** Migrations 160 to 199, in order. */
export const migrationsV160ToV199 = [
  {
    checksum: migrationChecksum(migrationOneHundredSixtySql),
    name: "pi-rpc-interpreter-24-24-0",
    sql: migrationOneHundredSixtySql,
    version: 160,
  },
  {
    checksum: migrationChecksum(migrationOneHundredSixtyOneSql),
    name: "session-switch-fence",
    sql: migrationOneHundredSixtyOneSql,
    version: 161,
  },
];
