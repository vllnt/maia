import type { readTurnRow } from "../../record/index.js";

/** The SQLite handle the turn readers take; a new `node:sqlite` import fails `sqlite-type-import`. */
export type QueueDatabase = Parameters<typeof readTurnRow>[0];
