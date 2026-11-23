import type { AreaSeed } from "./areas.js";

/**
 * The Sessions, Agents, steer and goal area's seed: it runs after the base
 * seed. The test Node cannot start a Session, so a spec for a Session
 * overrides its methods at the relay (`overrideMethod`) instead.
 */
export const seed: AreaSeed = () => Promise.resolve();
