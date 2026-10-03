import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

import type { CliIo } from "../command-line/index.js";

type AgentModule = {
  readonly runMaiaAgent?: (
    arguments_: readonly string[],
    options: {
      readonly io: Pick<CliIo, "stderr" | "stdout">;
    },
  ) => Promise<number>;
};

type ProductCliModule = {
  readonly runCli?: (
    arguments_: readonly string[],
    version: string,
    io: CliIo,
  ) => Effect.Effect<number>;
};

/** The two payloads the bootstrap loads on demand; module loading is a Promise. */
export type MaiaBootstrapDependencies = {
  readonly loadAgent: () => Promise<AgentModule>;
  readonly loadProductCli: () => Promise<ProductCliModule>;
};

type MaiaBootstrapInput = {
  readonly arguments_: readonly string[];
  readonly currentNodeVersion: string;
  readonly expectedNodeVersion: string;
  readonly io: CliIo;
  readonly version: string;
};

const EXIT_SOFTWARE = 70;
const EXIT_UNAVAILABLE = 69;
const EXIT_USAGE = 64;

/** `maia recovery`'s own arguments; with -h or --help the product CLI shows its help. */
const recoveryArguments = (
  arguments_: readonly string[],
): readonly string[] | undefined => {
  if (arguments_.includes("-h") || arguments_.includes("--help"))
    return undefined;
  if (arguments_[0] === "recovery") return arguments_.slice(1);
  if (arguments_[0] === "--json" && arguments_[1] === "recovery") {
    return ["--json", ...arguments_.slice(2)];
  }
  return undefined;
};

export const isAgentInvocation = (arguments_: readonly string[]): boolean =>
  arguments_[0] === "agent";

const reportBootstrapFailure = (
  subject: "Agent" | "CLI" | "recovery",
  io: CliIo,
): number => {
  const next =
    subject === "recovery" ? "reinstall Maia" : "run 'maia recovery'";
  io.stderr(`Maia ${subject} could not start; ${next}.\n`);
  return EXIT_SOFTWARE;
};

const load = <TModule>(loader: () => Promise<TModule>) =>
  Effect.tryPromise({ catch: (error) => error, try: loader });

/** A payload probe passes when its module loads and exports its entry; any failure fails it. */
const probe = <TModule>(
  loader: () => Promise<TModule>,
  passes: (module: TModule) => boolean,
): Effect.Effect<boolean> =>
  load(loader).pipe(
    Effect.map(passes),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(false),
    ),
  );

/** Probes the CLI payload, then the agent, one after the other. */
const probePayloads = (dependencies: MaiaBootstrapDependencies) =>
  Effect.all([
    probe(
      dependencies.loadProductCli,
      (module) => typeof module.runCli === "function",
    ),
    probe(
      dependencies.loadAgent,
      (module) => typeof module.runMaiaAgent === "function",
    ),
  ]).pipe(Effect.map(([cliPayload, agent]) => ({ agent, cliPayload })));

const formatRecovery = (
  ok: boolean,
  checks: readonly { readonly code: string; readonly ok: boolean }[],
): string => {
  const next = ok ? "maia agent -ne" : "reinstall Maia";
  return `Maia recovery ${ok ? "ok" : "failed"}\n${checks
    .map((check) => `  ${check.code}: ${check.ok ? "ok" : "failed"}`)
    .join("\n")}\n  next: ${next}\n`;
};

type RecoveryOutput = {
  readonly arguments_: readonly string[];
  readonly checks: readonly { readonly code: string; readonly ok: boolean }[];
  readonly input: MaiaBootstrapInput;
};

const writeRecoveryResult = (output: RecoveryOutput): boolean => {
  const { arguments_, checks, input } = output;
  const ok = checks.every((check) => check.ok);
  const result = {
    checks,
    command: "recovery",
    ok,
    repair: ok ? "none" : "reinstall",
    version: input.version,
  };
  input.io.stdout(
    arguments_.includes("--json")
      ? `${JSON.stringify({ ok, result })}\n`
      : formatRecovery(ok, checks),
  );
  return ok;
};

const runRecovery = (
  arguments_: readonly string[],
  input: MaiaBootstrapInput,
  dependencies: MaiaBootstrapDependencies,
): Effect.Effect<number> => {
  const option = arguments_.join(",");
  if (option !== "" && option !== "--json") {
    input.io.stderr("maia recovery: Usage: maia [--json] recovery\n");
    return Effect.succeed(EXIT_USAGE);
  }
  return Effect.map(probePayloads(dependencies), (payloads) => {
    const checks = [
      { code: "bootstrap", ok: true },
      {
        code: "node_runtime",
        ok: input.currentNodeVersion === input.expectedNodeVersion,
      },
      { code: "cli_payload", ok: payloads.cliPayload },
      { code: "agent", ok: payloads.agent },
    ];
    return writeRecoveryResult({ arguments_, checks, input })
      ? 0
      : EXIT_SOFTWARE;
  });
};

const requireSupportedNode = (
  input: MaiaBootstrapInput,
): number | undefined => {
  if (input.currentNodeVersion === input.expectedNodeVersion) return undefined;
  input.io.stderr(
    `Maia CLI requires Node ${input.expectedNodeVersion}; received ${input.currentNodeVersion}.\n`,
  );
  return EXIT_UNAVAILABLE;
};

const missingEntry = Effect.fail(new Error("The payload lacks its entry."));

type Payload<TModule> = {
  readonly input: MaiaBootstrapInput;
  readonly loader: () => Promise<TModule>;
  readonly run: (module: TModule) => Effect.Effect<number, unknown>;
  readonly subject: "Agent" | "CLI";
};

/** A payload that fails to load, lacks its entry or fails while running reports a bootstrap failure. */
const runPayload = <TModule>({
  input,
  loader,
  run,
  subject,
}: Payload<TModule>): Effect.Effect<number> =>
  load(loader).pipe(
    Effect.flatMap(run),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.sync(() => reportBootstrapFailure(subject, input.io)),
    ),
  );

const runAgent = (
  input: MaiaBootstrapInput,
  dependencies: MaiaBootstrapDependencies,
) =>
  runPayload({
    input,
    loader: dependencies.loadAgent,
    run: (module) => {
      const runMaiaAgent = module.runMaiaAgent;
      return typeof runMaiaAgent === "function"
        ? Effect.tryPromise({
            catch: (error) => error,
            try: () =>
              runMaiaAgent(input.arguments_.slice(1), { io: input.io }),
          })
        : missingEntry;
    },
    subject: "Agent",
  });

const runProductCli = (
  input: MaiaBootstrapInput,
  dependencies: MaiaBootstrapDependencies,
) =>
  runPayload({
    input,
    loader: dependencies.loadProductCli,
    run: (module) =>
      typeof module.runCli === "function"
        ? module.runCli(input.arguments_, input.version, input.io)
        : missingEntry,
    subject: "CLI",
  });

/**
 * The process program: recovery, the Node version gate, then the agent or the
 * product CLI, each loaded when it runs. It never fails; every outcome
 * is an exit code.
 */
export const runMaiaBootstrap = (
  input: MaiaBootstrapInput,
  dependencies: MaiaBootstrapDependencies,
): Effect.Effect<number> =>
  Effect.suspend(() => {
    const recovery = recoveryArguments(input.arguments_);
    if (recovery !== undefined)
      return runRecovery(recovery, input, dependencies);
    const unsupportedNode = requireSupportedNode(input);
    if (unsupportedNode !== undefined) return Effect.succeed(unsupportedNode);
    return isAgentInvocation(input.arguments_)
      ? runAgent(input, dependencies)
      : runProductCli(input, dependencies);
  });
