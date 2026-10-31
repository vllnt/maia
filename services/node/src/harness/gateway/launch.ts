import type { Connection } from "@maiaos/protocol";
import { Effect, Option, Redacted } from "effect";

import { readGatewayAccess } from "../../connection/gateway/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";

/**
 * The one place that turns a gateway Connection into launch inputs. Each
 * executor's launch adds these variables to its fixed allow-list; the key
 * travels in an environment value, never in an argument, a written
 * configuration file or a log.
 */
export const GATEWAY_API_KEY_VARIABLE = "MAIA_GATEWAY_API_KEY";
export const GATEWAY_PROVIDER_ID = "maia-gateway";

export type GatewayLaunch = {
  readonly baseUrl: string;
  readonly key: Redacted.Redacted;
  readonly model?: string;
};

type EnvironmentEntries = readonly (readonly [string, string])[];

/**
 * The gateway a Session's Connection names, with its key read for this
 * launch; `undefined` for a vendor account. A gateway without a readable key
 * fails closed.
 */
export const resolveGatewayLaunch = (
  secrets: SecretStoreService | undefined,
  connection: Connection,
  model: string | undefined,
): Effect.Effect<GatewayLaunch | undefined, NodeRuntimeError> =>
  readGatewayAccess(secrets, connection).pipe(
    Effect.map((access) =>
      Option.getOrUndefined(
        Option.map(access, (found) => ({
          ...found,
          ...(model === undefined ? {} : { model }),
        })),
      ),
    ),
  );

/**
 * Claude Code speaks Anthropic Messages to `ANTHROPIC_BASE_URL` and sends
 * `ANTHROPIC_AUTH_TOKEN` as a bearer token, the form gateways accept.
 */
export const claudeGatewayEnvironment = (
  gateway: GatewayLaunch,
): EnvironmentEntries => [
  ["ANTHROPIC_AUTH_TOKEN", Redacted.value(gateway.key)],
  ["ANTHROPIC_BASE_URL", gateway.baseUrl],
  ...(gateway.model === undefined
    ? []
    : [["ANTHROPIC_MODEL", gateway.model] as const]),
];

/** Codex reads the key from the variable its `model_provider` names. */
export const codexGatewayEnvironment = (
  gateway: GatewayLaunch,
): EnvironmentEntries => [
  [GATEWAY_API_KEY_VARIABLE, Redacted.value(gateway.key)],
];

const tomlString = (value: string): string => JSON.stringify(value);
const provider = `model_providers.${GATEWAY_PROVIDER_ID}`;

/**
 * `-c` overrides that give Codex a Maia-managed `model_provider` speaking
 * the Responses API to the gateway and naming the key's variable. Codex runs
 * on an empty per-Session `CODEX_HOME`, so no user configuration mixes in,
 * and Maia writes no file: the key never reaches a disk Codex reads. The
 * shell environment policy keeps the key out of every command Codex runs.
 */
export const codexGatewayArguments = (
  gateway: GatewayLaunch,
): readonly string[] =>
  [
    `model_provider=${tomlString(GATEWAY_PROVIDER_ID)}`,
    `${provider}.name=${tomlString("Maia gateway")}`,
    `${provider}.base_url=${tomlString(`${gateway.baseUrl}/v1`)}`,
    `${provider}.env_key=${tomlString(GATEWAY_API_KEY_VARIABLE)}`,
    `${provider}.wire_api=${tomlString("responses")}`,
    `shell_environment_policy.exclude=[${tomlString(GATEWAY_API_KEY_VARIABLE)}]`,
    ...(gateway.model === undefined
      ? []
      : [`model=${tomlString(gateway.model)}`]),
  ].flatMap((override) => ["-c", override]);
