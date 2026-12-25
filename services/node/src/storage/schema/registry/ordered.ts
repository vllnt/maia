import { migrationsV001ToV039 } from "./v001-v039.js";
import { migrationsV040ToV079 } from "./v040-v079.js";
import { migrationsV080ToV119 } from "./v080-v119.js";
import { migrationsV120ToV159 } from "./v120-v159.js";
import { migrationsV160ToV199 } from "./v160-v199.js";

/** Every migration this executable applies, in version order. */
export const migrations = [
  ...migrationsV001ToV039,
  ...migrationsV040ToV079,
  ...migrationsV080ToV119,
  ...migrationsV120ToV159,
  ...migrationsV160ToV199,
];
