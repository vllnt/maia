import type { AreaSeed } from "./areas.js";

/**
 * The Routines and runs area's seed: it runs after the base seed. Add the
 * Routines and runs this area's specs need; the base seed holds one Routine.
 */
export const seed: AreaSeed = () => Promise.resolve();
