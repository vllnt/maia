import { query } from "@anthropic-ai/claude-agent-sdk";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect, Redacted } from "effect";

import type { ProcessResourceManagerService } from "../../../runtime/process/resource/index.js";
import { gatewayKeyRef } from "../../../secret-store/index.js";
import type { SessionRuntimeAdmission } from "../../../session/runtime/index.js";
import { makeMemorySecretStore } from "../../../testing/memory-secret-store.js";
import {
  claudeCodeRegistration,
  makeClaudeExecutorRuntime,
} from "../../claude/index.js";
import {
  codexCliRegistration,
  makeCodexExecutorRuntime,
} from "../../codex/index.js";
import {
  makeMaiaAgentExecutorRegistration,
  makePiExecutorRegistration,
} from "../../pi-executor/index.js";
import { directGatewayProxy } from "../../testing/gateway-proxy.js";

import { REPLAY_CONNECTION, type World } from "./drive.js";
import { SCRIPTED_MODEL } from "./model.js";
import type { Rig } from "./rig.js";
import type { Scenario } from "./scenarios.js";
import {
  connectionOf,
  SCRIPTED_KEY,
  SESSION_CREDENTIAL,
  type Stage,
  type WorldParts,
} from "./stage.js";
import type { Launcher } from "./tape/index.js";

/** The reading executors that ask a person through Maia's question tool. */
const QUESTION_EXECUTORS: ReadonlySet<string> = new Set([
  EXECUTOR_IDS.maiaAgent,
  EXECUTOR_IDS.pi,
]);

/** Whose adapter to build, and what it launches through. */
export type Adapter = {
  readonly executorId: string;
  readonly manager: ProcessResourceManagerService;
  readonly rig: Rig;
  readonly stage: Stage;
};

/** What both adapters depend on: the stage, the manager and a key no service knows. */
const dependenciesOf = ({ manager, rig, stage }: Adapter) =>
  Effect.gen(function* () {
    const secrets = makeMemorySecretStore();
    yield* secrets.put(
      gatewayKeyRef(REPLAY_CONNECTION),
      Redacted.make(SCRIPTED_KEY),
    );
    return {
      approvals: rig.approvals,
      environment: stage.environment,
      /* The fixtures hold the launch a Session made straight to the scripted model. */
      gatewayProxy: directGatewayProxy,
      maiaVersion: "0.0.0",
      manager,
      /* A recording runs on Linux, and a replay launches as the recording did wherever it runs. */
      platform: "linux" as const,
      readConnection: () => Effect.succeed(connectionOf(stage)),
      recordLimit: () => Effect.void,
      secrets,
      sessionCredential: () => Effect.succeed(SESSION_CREDENTIAL),
      workerCli: stage.workerCli,
    };
  });

/**
 * What a launch line reads from a run's Node: the model key, which keeps its
 * name alone, and the variables the adapter starts from.
 */
export const launcherOf = (stage: Stage): Launcher => ({
  credentials: [SCRIPTED_KEY],
  inherited: stage.environment,
});

type RuntimeOptions = {
  readonly admission: SessionRuntimeAdmission;
  readonly streams: Rig["streams"];
};

type Shared = Effect.Success<ReturnType<typeof dependenciesOf>>;

const claudeAdapter = (
  executable: string,
  shared: Shared,
  options: RuntimeOptions,
) =>
  Effect.map(
    makeClaudeExecutorRuntime(
      {
        ...shared,
        query: (request) => query(request),
        resolveExecutable: () => Effect.succeed({ executable }),
      },
      options,
    ),
    claudeCodeRegistration,
  );

/** The real adapter of one vendor executor over the run's dependencies. */
const adapterRegistration = (
  adapter: Adapter,
  shared: Shared,
  options: RuntimeOptions,
) => {
  const { executable, fileSystem } = adapter.stage;
  const dependencies = {
    ...shared,
    fileSystem,
    resolveExecutable: () =>
      Effect.succeed({ executable, prefixArguments: [] }),
  };
  switch (adapter.executorId) {
    case EXECUTOR_IDS.claudeCode:
      return claudeAdapter(executable, shared, options);
    case EXECUTOR_IDS.maiaAgent:
      return makeMaiaAgentExecutorRegistration(dependencies, options);
    case EXECUTOR_IDS.pi:
      return makePiExecutorRegistration(dependencies, options);
    default:
      return Effect.map(
        makeCodexExecutorRuntime(dependencies, options),
        codexCliRegistration,
      );
  }
};

/** The real adapter of a vendor executor, launching through the adapter's manager. */
export const registrationOf =
  (adapter: Adapter) => (admission: SessionRuntimeAdmission) =>
    Effect.gen(function* () {
      const shared = yield* dependenciesOf(adapter);
      const options = { admission, streams: adapter.rig.streams };
      return [yield* adapterRegistration(adapter, shared, options)];
    });

export const worldOf = (
  {
    executorId,
    scenario,
    stage,
  }: {
    readonly executorId: string;
    readonly scenario: Scenario;
    readonly stage: Stage;
  },
  parts: WorldParts,
): World => ({
  ...parts,
  /*
   * A vendor adapter holds a request for a person when the Session may write,
   * and never otherwise. The Maia agent and pi run reading Sessions alone
   * and ask through Maia's question tool.
   */
  access:
    scenario.needs.includes("approvals") && !QUESTION_EXECUTORS.has(executorId)
      ? "write"
      : "read",
  folders: stage.folders,
  model: SCRIPTED_MODEL,
});
