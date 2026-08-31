import { Effect } from "effect";

import type { ResourceUnavailableReason, ResourceValue } from "./contract.js";
import type { LinuxProcessIdentity } from "./linux-process-identity.js";
import { processResourcePolicy } from "./policy.js";
import type { PsProcessRow } from "./ps-snapshot.js";

export type SampledProcessRow = PsProcessRow & {
  readonly fileDescriptorCount: ResourceValue<number>;
  readonly ioReadBytes: ResourceValue<number>;
  readonly ioWriteBytes: ResourceValue<number>;
  readonly processIdentity?: LinuxProcessIdentity;
};

const validProcessGroups = (processGroupIds: readonly number[]): boolean =>
  processGroupIds.length <= processResourcePolicy.maximumActiveTrees &&
  processGroupIds.every(
    (processGroupId) =>
      Number.isSafeInteger(processGroupId) && processGroupId > 0,
  );

/**
 * Observation remains unavailable while Maia lacks one identity-bound helper
 * for launch, sampling, signalling, and reaping. Spawning `/bin/ps` here would
 * create an unregistered helper and its cancellation would require the same
 * unsafe numeric signal that the manager rejects.
 */
export const sampleProcessGroups = Effect.fn("ProcessSampler.sampleGroups")(
  function* (
    processGroupIds: readonly number[],
  ): Effect.fn.Return<readonly SampledProcessRow[], ResourceUnavailableReason> {
    if (!validProcessGroups(processGroupIds)) {
      return yield* Effect.fail("sampler_output_limit" as const);
    }
    if (processGroupIds.length === 0) return [];
    return yield* Effect.fail("platform_unsupported" as const);
  },
);
