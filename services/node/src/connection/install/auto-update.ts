import { type ConnectionExecutor, EXECUTOR_IDS } from "@maiaos/protocol";
import { Clock, Duration, Effect, Schedule } from "effect";

import { nodeAutomationActorId } from "../../node-automation/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import {
  confirmChange,
  type HarnessChangeServices,
  previewChange,
} from "./change.js";
import { planChange } from "./plan.js";

/** How often the Node looks for a release to update to. */
export const AUTO_UPDATE_INTERVAL = Duration.hours(6);

export type AutoUpdateServices = HarnessChangeServices & {
  readonly upkeep: {
    /** The update policy of the CLI's approval; none while it has no approval. */
    readonly state: (
      executor: ConnectionExecutor,
    ) => Effect.Effect<
      undefined | { readonly policy: string },
      NodeRuntimeError
    >;
  };
};

/** What one automatic pass did for one CLI. */
export type AutoUpdateOutcome = "not-auto" | "unchanged" | "updated";

/**
 * A fresh command for each pass, named by the time it starts. The plan check
 * already keeps a pass from installing a release twice, and a reused id
 * would replay an old receipt or conflict with it.
 */
const autoCommandId = (
  executor: ConnectionExecutor,
  version: string,
  startedAt: number,
) => `harness_auto_update_${executor}_${version}_${String(startedAt)}`;

/**
 * Updates one CLI whose policy is `auto` to the newest release that is at
 * least 7 days old, through the same preview and confirmation a person
 * uses. The Node confirms as its own automation actor; the person consented
 * when they set the policy.
 */
export const autoUpdate = Effect.fn("HarnessChange.autoUpdate")(function* (
  services: AutoUpdateServices,
  executor: ConnectionExecutor,
): Effect.fn.Return<AutoUpdateOutcome, NodeRuntimeError> {
  const state = yield* services.upkeep.state(executor);
  if (state?.policy !== "auto") return "not-auto";
  const planned = yield* planChange(services, "update", executor);
  if (planned.state !== "ready") return "unchanged";
  const actorId = nodeAutomationActorId("harness-updater", executor);
  const commandId = autoCommandId(
    executor,
    planned.plan.version,
    yield* Clock.currentTimeMillis,
  );
  const kind = "update";
  const previewed = yield* previewChange(services, actorId, {
    kind,
    parameters: { commandId, executor },
  });
  if (previewed.state !== "ready") return "unchanged";
  const { inputDigest, proof } = previewed;
  yield* confirmChange(services, actorId, {
    kind,
    parameters: { commandId, executor, inputDigest, proof },
  });
  return "updated";
});

/** One pass over both CLIs; a failure for one leaves the other to run. */
export const autoUpdatePass = (services: AutoUpdateServices) =>
  Effect.forEach([EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.codex], (executor) =>
    autoUpdate(services, executor).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("harness_auto_update_failed", {
          code: error.code,
          executor,
        }),
      ),
      Effect.orElseSucceed(() => "unchanged" as const),
    ),
  );

/** Runs a pass at once and then every interval, for the life of the caller's scope. */
export const startAutoUpdate = (services: AutoUpdateServices) =>
  Effect.forkScoped(
    autoUpdatePass(services).pipe(
      Effect.repeat(Schedule.spaced(AUTO_UPDATE_INTERVAL)),
    ),
  );
