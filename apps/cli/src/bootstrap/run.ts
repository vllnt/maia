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

/** `maia doctor` without help: the bootstrap checks the installation first. */
const isDoctor = (arguments_: readonly string[]): boolean =>
  !arguments_.includes("-h") &&
  !arguments_.includes("--help") &&
  arguments_.find((token) => !token.startsWith("-")) === "doctor";

export const isAgentInvocation = (arguments_: readonly string[]): boolean =>
  arguments_[0] === "agent";

const reportBootstrapFailure = (
  subject: "Agent" | "CLI",
  io: CliIo,
): number => {
  io.stderr(`Maia ${subject} could not start; run 'maia doctor'.\n`);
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

const formatInstallation = (
  checks: readonly { readonly code: string; readonly ok: boolean }[],
): string =>
  `Maia doctor failed\n${checks
    .map(
      (check) =>
        `  ${check.code} (this machine): ${check.ok ? "ok" : "failed; next: reinstall Maia"}`,
    )
    .join("\n")}\n`;

type RecoveryOutput = {
  readonly arguments_: readonly string[];
  readonly checks: readonly { readonly code: string; readonly ok: boolean }[];
  readonly input: MaiaBootstrapInput;
};

/** A broken installation: the product CLI cannot run its own doctor. */
const writeInstallationFailure = (output: RecoveryOutput): number => {
  const { arguments_, checks, input } = output;
  const result = {
    checks: checks.map((check) => ({
      ...(check.ok ? check : { ...check, next: "reinstall Maia" }),
      scope: "machine",
    })),
    command: "doctor",
    ok: false,
    version: input.version,
  };
  input.io.stdout(
    arguments_.includes("--json")
      ? `${JSON.stringify({ ok: true, result })}\n`
      : formatInstallation(checks),
  );
  return EXIT_SOFTWARE;
};

/**
 * `maia doctor` checks the bootstrap, the Node runtime and both payloads
 * first; a sound installation then runs the product CLI's doctor, which
 * checks the Node and accounts.
 */
const runDoctor = (
  input: MaiaBootstrapInput,
  dependencies: MaiaBootstrapDependencies,
): Effect.Effect<number> =>
  Effect.flatMap(probePayloads(dependencies), (payloads) => {
    const checks = [
      { code: "bootstrap", ok: true },
      {
        code: "node_runtime",
        ok: input.currentNodeVersion === input.expectedNodeVersion,
      },
      { code: "cli_payload", ok: payloads.cliPayload },
      { code: "agent", ok: payloads.agent },
    ];
    return checks.every((check) => check.ok)
      ? runProductCli(input, dependencies)
      : Effect.succeed(
          writeInstallationFailure({
            arguments_: input.arguments_,
            checks,
            input,
          }),
        );
  });

/**
 * The global `--json`, anywhere before `--`. `maia agent` reads its own
 * arguments, so a `--json` there is the agent's.
 */
const wantsJson = (arguments_: readonly string[]): boolean => {
  if (isAgentInvocation(arguments_)) return false;
  const end = arguments_.indexOf("--");
  return (end === -1 ? arguments_ : arguments_.slice(0, end)).includes(
    "--json",
  );
};

/** A Node other than the embedded one: the standard error envelope under `--json`, a line of text otherwise. */
const requireSupportedNode = (
  input: MaiaBootstrapInput,
): number | undefined => {
  if (input.currentNodeVersion === input.expectedNodeVersion) return undefined;
  const message = `Maia CLI requires Node ${input.expectedNodeVersion}; received ${input.currentNodeVersion}.`;
  input.io.stderr(
    wantsJson(input.arguments_)
      ? `${JSON.stringify({
          error: { code: "runtime_unsupported", message, retryable: false },
          ok: false,
        })}\n`
      : `${message}\n`,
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
 * The process program: doctor, the Node version gate, then the agent or the
 * product CLI, each loaded when it runs. It never fails; every outcome
 * is an exit code.
 */
export const runMaiaBootstrap = (
  input: MaiaBootstrapInput,
  dependencies: MaiaBootstrapDependencies,
): Effect.Effect<number> =>
  Effect.suspend(() => {
    if (isDoctor(input.arguments_)) return runDoctor(input, dependencies);
    const unsupportedNode = requireSupportedNode(input);
    if (unsupportedNode !== undefined) return Effect.succeed(unsupportedNode);
    return isAgentInvocation(input.arguments_)
      ? runAgent(input, dependencies)
      : runProductCli(input, dependencies);
  });
