import { Effect } from "effect";

import {
  type InstallPlan,
  keyValues,
  renderActivateScript,
  renderPruneScript,
} from "../host/index.js";

import { listedValues, runStep } from "./step/index.js";

/**
 * Writes launcher, unit and the active manifest (which still lists what
 * pruning drops), then starts or restarts the unit when needed.
 */
export const activateRelease = (plan: InstallPlan, nonce: string) =>
  runStep(
    "Activate",
    renderActivateScript({
      description: `Maia Node ${plan.profile}`,
      firstInstall: plan.mode === "install",
      manifest: plan.activeManifest,
      nonce,
      root: plan.root,
      ...(plan.running === undefined ? {} : { running: plan.running }),
      service: plan.service,
    }),
  ).pipe(
    Effect.map((result) => {
      const values = keyValues(result.stdout);
      return {
        changed: values.get("changed") === "1",
        restarted: values.get("restarted") === "1",
      };
    }),
  );

/** Removes the releases the plan drops and upload leftovers; returns what went. */
export const pruneReleases = (plan: InstallPlan, nonce: string) =>
  runStep("Prune", renderPruneScript({ nonce, plan, root: plan.root })).pipe(
    Effect.map((result) =>
      listedValues(
        result.stdout,
        "removed",
        new Set([
          ...plan.prune.releases.map((id) => `versions/${id}`),
          ...plan.prune.runtimes.map((id) => `runtime/${id}`),
        ]),
      ),
    ),
  );
