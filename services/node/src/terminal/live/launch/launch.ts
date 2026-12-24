import {
  type LiveTerminalCreateParameters,
  type LiveTerminalCreateResult,
  liveTerminalCreateResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { liveTerminalCommandRequestDigest } from "../../storage/commands/index.js";
import {
  type LiveTerminalRuntimeState,
  persistedLiveTerminalResult,
} from "../runtime-state/index.js";

import { executeAttemptedCreate } from "./attempt.js";
import {
  accountEnvironment,
  admittedTerminalAccount,
  defaultLaunchDependencies,
  type LiveTerminalLaunchDependencies,
  type PreflightInput,
  preflightLiveTerminalCreate,
  requireAdmittedProgram,
} from "./preflight.js";

/** Before any record: a host with Terminals, and a listed program if any. */
const requireLaunchableTerminal = (
  parameters: LiveTerminalCreateParameters,
): Effect.Effect<void, ReturnType<typeof makeNodeRuntimeError>> =>
  process.platform === "darwin" || process.platform === "linux"
    ? requireAdmittedProgram(parameters)
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Interactive live Terminals run on macOS and Linux only.",
        ),
      );

const findDuplicateCreate = (
  state: LiveTerminalRuntimeState,
  parameters: LiveTerminalCreateParameters,
  requestDigest: string,
) =>
  persistedLiveTerminalResult(state, {
    commandId: parameters.commandId,
    method: "terminal.create",
    requestDigest,
    schema: liveTerminalCreateResultSchema,
  });

const createUnderPermit = Effect.fn("LiveTerminal.createUnderPermit")(
  function* (input: PreflightInput) {
    const preflight = yield* preflightLiveTerminalCreate(input);
    if (preflight.state === "acknowledged") return preflight.result;
    return yield* Effect.uninterruptibleMask((restore) =>
      executeAttemptedCreate(
        {
          ...preflight,
          dependencies: input.dependencies,
          parameters: input.parameters,
          requestDigest: input.requestDigest,
          runtime: input.state,
        },
        restore,
      ),
    );
  },
);

const createLiveTerminalWithDependencies = Effect.fn("LiveTerminal.create")(
  function* (
    state: LiveTerminalRuntimeState,
    parameters: LiveTerminalCreateParameters,
    dependencies: LiveTerminalLaunchDependencies,
  ): Effect.fn.Return<
    LiveTerminalCreateResult,
    ReturnType<typeof makeNodeRuntimeError>
  > {
    yield* requireLaunchableTerminal(parameters);
    const requestDigest = liveTerminalCommandRequestDigest(
      "terminal.create",
      parameters,
    );
    const duplicate = yield* findDuplicateCreate(
      state,
      parameters,
      requestDigest,
    );
    if (duplicate !== undefined) return duplicate;
    return yield* state.launchAdmission.withPermit(
      createUnderPermit({
        dependencies,
        parameters,
        requestDigest,
        state,
      }).pipe(
        Effect.map((result) => liveTerminalCreateResultSchema.parse(result)),
      ),
    );
  },
);

export const createLiveTerminal = (
  state: LiveTerminalRuntimeState,
  parameters: LiveTerminalCreateParameters,
): Effect.Effect<
  LiveTerminalCreateResult,
  ReturnType<typeof makeNodeRuntimeError>
> =>
  createLiveTerminalWithDependencies(
    state,
    parameters,
    defaultLaunchDependencies,
  );

export const liveTerminalLaunchInternals = {
  accountEnvironment,
  admittedTerminalAccount,
  createLiveTerminalWithDependencies,
};
