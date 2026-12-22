import type { AgentsDetectResult } from "@maiaos/protocol";
import { VENDOR_EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import type {
  SkillsHarness,
  SkillsListService,
  SkillsReading,
} from "./skills-list.js";

/** The part of the vendor CLI service that detection uses: a harness binary and its version. */
export type VersionReader = {
  readonly detect: (
    executor: SkillsHarness,
    options: { readonly versionOnly: true },
  ) => Effect.Effect<{
    readonly binary: { readonly found: boolean; readonly version?: string };
  }>;
};

export type AgentsDetectServices = {
  readonly profile: string;
  readonly skillsList?: SkillsListService;
  readonly vendorCli?: VersionReader;
};

type Scope = AgentsDetectResult["scopes"]["user"];

/** Each harness's id is also the executor the vendor CLI service detects. */
const HARNESSES = VENDOR_EXECUTOR_IDS satisfies readonly SkillsHarness[];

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

const NO_LISTING: SkillsReading = { reason: "failed", status: "unavailable" };

/** The scope the protocol carries: the reason, and the shared folder a refusal names. */
const scopeOf = (reading: SkillsReading): Scope => {
  if (reading.status === "ok") return { status: "ok" };
  if (reading.reason === "read_denial_shared_ancestor") return reading;
  return { reason: reading.reason, status: "unavailable" };
};

const versionOf = (services: AgentsDetectServices, id: SkillsHarness) =>
  services.vendorCli === undefined
    ? Effect.succeed({ found: false } as const)
    : services.vendorCli
        .detect(id, { versionOnly: true })
        .pipe(Effect.map((probe) => probe.binary));

const harnessOf = (
  id: SkillsHarness,
  binary: { readonly found: boolean; readonly version?: string },
  reading: SkillsReading,
) => ({
  folders:
    reading.status === "ok"
      ? reading.folders
          .filter((folder) => folder.harness === id)
          .map((folder) => ({ path: folder.path, scope: "user" as const }))
      : [],
  found: binary.found,
  id,
  ...(binary.found && binary.version !== undefined
    ? { version: binary.version }
    : {}),
});

/** `agents.detect`: installed harnesses and the user folders that hold their installed Skills. */
export const executeAgentsDetect = Effect.fn("Agents.detect")(function* (
  services: AgentsDetectServices,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<AgentsDetectResult, NodeRuntimeError> {
  yield* requireOperator(services.profile, invocationCredential);
  const [reading, binaries] = yield* Effect.all(
    [
      services.skillsList === undefined
        ? Effect.succeed(NO_LISTING)
        : services.skillsList.list(),
      Effect.forEach(HARNESSES, (id) => versionOf(services, id)),
    ],
    { concurrency: "unbounded" },
  );
  return {
    harnesses: HARNESSES.map((id, index) =>
      harnessOf(id, binaries[index] ?? { found: false }, reading),
    ),
    method: "agents.detect",
    scopes: { user: scopeOf(reading) },
  };
});
