import {
  currentManifest,
  type HostFacts,
  type InstallManifest,
  pinnedDirectoriesFromPath,
} from "../assessment/index.js";

import type { ServiceDefinition } from "./model.js";
import { activeOf, serviceDefinition } from "./service.js";

export type RollbackOutcome =
  | { readonly _tag: "Blocked"; readonly message: string }
  | {
      readonly _tag: "Ready";
      readonly manifest: InstallManifest;
      readonly service: ServiceDefinition;
    };

/** The service of the active release, or undefined when no release is active. */
export const activeService = (
  facts: HostFacts,
): ServiceDefinition | undefined => {
  const current = currentManifest(facts);
  const active = activeOf(current);
  return current === undefined || active === undefined
    ? undefined
    : serviceDefinition({
        home: facts.home,
        pathDirectories: pinnedDirectoriesFromPath(facts.unit.path, facts.root),
        profile: current.profile,
        releaseId: active.id,
        root: facts.root,
        runtimeId: active.runtime,
      });
};

/** The installed manifest, its active release and the previous one, when all three remain on the host. */
const rollbackPair = (facts: HostFacts) => {
  const current = currentManifest(facts);
  const active = activeOf(current);
  const target = current?.releases.find(
    (release) => release.id === current.previous,
  );
  return current === undefined ||
    active === undefined ||
    target === undefined ||
    !facts.versions.includes(target.id) ||
    !facts.runtimes.includes(target.runtime)
    ? undefined
    : { active, current, target };
};

const NO_ROLLBACK_TARGET: RollbackOutcome = {
  _tag: "Blocked",
  message: "No installed previous release remains to roll back to.",
};

/** The rollback target: the previous release, with the same service shape. */
export const planRollback = (facts: HostFacts): RollbackOutcome => {
  const pair = rollbackPair(facts);
  if (pair === undefined) return NO_ROLLBACK_TARGET;
  const { active, current, target } = pair;
  const pathDirectories = pinnedDirectoriesFromPath(
    facts.unit.path,
    facts.root,
  );
  return {
    _tag: "Ready",
    manifest: { ...current, active: target.id, previous: active.id },
    service: serviceDefinition({
      home: facts.home,
      pathDirectories,
      profile: current.profile,
      releaseId: target.id,
      root: facts.root,
      runtimeId: target.runtime,
    }),
  };
};
