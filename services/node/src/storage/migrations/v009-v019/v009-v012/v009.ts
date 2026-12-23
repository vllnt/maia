import {
  controllerSql,
  generationTriggersSql,
  mutationsSql,
  mutationTriggersSql,
  observationSql,
  sessionsSql,
} from "./v009/index.js";

/** Migration 9: the live terminal tables, their bounds and their triggers. */
export const migrationNineSql = [
  sessionsSql,
  generationTriggersSql,
  observationSql,
  controllerSql,
  mutationsSql,
  mutationTriggersSql,
].join("");
