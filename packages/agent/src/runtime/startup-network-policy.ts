import { Context, Effect, Layer } from "effect";

const OFFLINE_FLAG_VALUE = "1";

type PiStartupEnvironment = NodeJS.ProcessEnv;

export class PiStartupNetworkPolicy extends Context.Service<
  PiStartupNetworkPolicy,
  { readonly apply: Effect.Effect<void> }
>()("@maiaos/agent/PiStartupNetworkPolicy") {
  static readonly layer = (environment: PiStartupEnvironment) =>
    Layer.succeed(
      PiStartupNetworkPolicy,
      PiStartupNetworkPolicy.of({
        apply: Effect.sync(() => {
          environment.PI_OFFLINE = OFFLINE_FLAG_VALUE;
          environment.PI_SKIP_VERSION_CHECK = OFFLINE_FLAG_VALUE;
        }),
      }),
    );
}

const applyPiStartupNetworkPolicy = PiStartupNetworkPolicy.use(
  ({ apply }) => apply,
);

/**
 * Establishes a permanent process invariant before entering official Pi.
 * Pi 0.85.1 uses these supported flags for automatic startup traffic;
 * its explicitly selected model/provider transport remains available.
 */
export const enforcePiStartupNetworkPolicy = (): void => {
  Effect.runSync(
    applyPiStartupNetworkPolicy.pipe(
      Effect.provide(PiStartupNetworkPolicy.layer(process.env)),
    ),
  );
};

/** Redirect official Pi config paths to a Maia-owned directory for this process. */
export const bindMaiaOwnedPiAgentDirectory = (agentDirectory: string): void => {
  const environment = process.env;
  environment.PI_CODING_AGENT_DIR = agentDirectory;
};
