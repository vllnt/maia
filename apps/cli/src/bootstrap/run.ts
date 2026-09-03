import type { CliIo } from "../command-line/output.js";

type AgentHarnessModule = {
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
  ) => Promise<number>;
};

export type MaiaBootstrapDependencies = {
  readonly loadAgentHarness: () => Promise<AgentHarnessModule>;
  readonly loadProductCli: () => Promise<ProductCliModule>;
};

export type MaiaBootstrapInput = {
  readonly arguments_: readonly string[];
  readonly currentNodeVersion: string;
  readonly expectedNodeVersion: string;
  readonly io: CliIo;
  readonly version: string;
};

const EXIT_SOFTWARE = 70;
const EXIT_UNAVAILABLE = 69;
const EXIT_USAGE = 64;

const recoveryArguments = (
  arguments_: readonly string[],
): readonly string[] | undefined => {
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

const safeProbe = async (probe: () => Promise<boolean>): Promise<boolean> => {
  try {
    return await probe();
  } catch {
    return false;
  }
};

const probePayloads = async (dependencies: MaiaBootstrapDependencies) => {
  const cliPayload = await safeProbe(async () => {
    const module = await dependencies.loadProductCli();
    return typeof module.runCli === "function";
  });
  const agentHarness = await safeProbe(async () => {
    const module = await dependencies.loadAgentHarness();
    return typeof module.runMaiaAgent === "function";
  });
  return { agentHarness, cliPayload };
};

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

const runRecovery = async (
  arguments_: readonly string[],
  input: MaiaBootstrapInput,
  dependencies: MaiaBootstrapDependencies,
): Promise<number> => {
  const option = arguments_.join(",");
  if (option !== "" && option !== "--json") {
    input.io.stderr("maia recovery: Usage: maia [--json] recovery\n");
    return EXIT_USAGE;
  }
  const payloads = await probePayloads(dependencies);
  const checks = [
    { code: "bootstrap", ok: true },
    {
      code: "node_runtime",
      ok: input.currentNodeVersion === input.expectedNodeVersion,
    },
    { code: "cli_payload", ok: payloads.cliPayload },
    { code: "agent_harness", ok: payloads.agentHarness },
  ];
  return writeRecoveryResult({ arguments_, checks, input }) ? 0 : EXIT_SOFTWARE;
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

const runAgent = async (
  input: MaiaBootstrapInput,
  dependencies: MaiaBootstrapDependencies,
): Promise<number> => {
  try {
    const module = await dependencies.loadAgentHarness();
    if (typeof module.runMaiaAgent !== "function") {
      return reportBootstrapFailure("Agent", input.io);
    }
    return await module.runMaiaAgent(input.arguments_.slice(1), {
      io: input.io,
    });
  } catch {
    return reportBootstrapFailure("Agent", input.io);
  }
};

const runProductCli = async (
  input: MaiaBootstrapInput,
  dependencies: MaiaBootstrapDependencies,
): Promise<number> => {
  try {
    const module = await dependencies.loadProductCli();
    if (typeof module.runCli !== "function") {
      return reportBootstrapFailure("CLI", input.io);
    }
    return await module.runCli(input.arguments_, input.version, input.io);
  } catch {
    return reportBootstrapFailure("CLI", input.io);
  }
};

export const runMaiaBootstrap = async (
  input: MaiaBootstrapInput,
  dependencies: MaiaBootstrapDependencies,
): Promise<number> => {
  const recovery = recoveryArguments(input.arguments_);
  if (recovery !== undefined) {
    return runRecovery(recovery, input, dependencies);
  }
  const unsupportedNode = requireSupportedNode(input);
  if (unsupportedNode !== undefined) return unsupportedNode;
  return isAgentInvocation(input.arguments_)
    ? runAgent(input, dependencies)
    : runProductCli(input, dependencies);
};
