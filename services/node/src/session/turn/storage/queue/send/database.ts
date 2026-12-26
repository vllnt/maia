import type { readSession } from "../../../../storage/record/index.js";

/** The SQLite handle the Session readers take; a new `node:sqlite` import fails `sqlite-type-import`. */
export type SendDatabase = Parameters<typeof readSession>[0];
