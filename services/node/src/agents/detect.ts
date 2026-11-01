import type { AgentsDetectResult } from "@maiaos/protocol";
import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

/** The part of the vendor CLI service that detection uses: a harness binary and its version. */
export type VersionReader = {
  readonly detect: (
    executor: Harness,
    options: { readonly versionOnly: true },
  ) => Effect.Effect<{
    readonly binary: { readonly found: boolean; readonly version?: string };
  }>;
};

export type AgentsDetectServices = {
  readonly profile: string;
  readonly vendorCli?: VersionReader;
};

type Harness = AgentsDetectResult["harnesses"][number]["id"];

/** Each harness's id is also the executor the vendor CLI service detects. */
const HARNESSES = [
  "claude-code",
  "codex-cli",
] as const satisfies readonly Harness[];

const denied = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Agent detection requires an authenticated operator without an Invocation attachment.",
  );

// Reads the machine and starts a child process: the authenticated operator
// alone may ask, as for `connection.detect`, and before anything runs.
const requireOperator = (
  profile: string,
  invocationCredential: Uint8Array | undefined,
) =>
  Effect.gen(function* () {
    if (invocationCredential !== undefined) return yield* Effect.fail(denied());
    const client = yield* showAuthenticatedClientContext(profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(denied());
  });

const versionOf = (services: AgentsDetectServices, id: Harness) =>
  services.vendorCli === undefined
    ? Effect.succeed({ found: false } as const)
    : services.vendorCli
        .detect(id, { versionOnly: true })
        .pipe(Effect.map((probe) => probe.binary));

/** `agents.detect`: installed harnesses and their versions. */
export const executeAgentsDetect = Effect.fn("Agents.detect")(function* (
  services: AgentsDetectServices,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<AgentsDetectResult, NodeRuntimeError> {
  yield* requireOperator(services.profile, invocationCredential);
  const binaries = yield* Effect.forEach(
    HARNESSES,
    (id) => versionOf(services, id),
    { concurrency: "unbounded" },
  );
  return {
    harnesses: HARNESSES.map((id, index) => {
      const binary = binaries[index] ?? { found: false };
      return {
        found: binary.found,
        id,
        ...(binary.found && binary.version !== undefined
          ? { version: binary.version }
          : {}),
      };
    }),
    method: "agents.detect",
  };
});
