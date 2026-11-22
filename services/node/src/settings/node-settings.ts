import {
  checkNodeSettings,
  DEPRECATED_VARIABLES,
  DEPRECATED_VARIABLES_CANARY_LINE,
  type DeprecatedVariable,
  type NodeSettings,
  parseMaiaConfig,
} from "@maiaos/agent/config";
import { Config, ConfigProvider, Context, Effect, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

/** Every `[node]` key at its default, from the one schema. */
export const defaultNodeSettings: NodeSettings = parseMaiaConfig({
  file: "config.toml",
  text: "",
}).node;

/**
 * The `[node]` settings of this process. `withProcessSettings` provides the
 * resolved value once at start; a test, or a caller that provides nothing,
 * gets the defaults, so no reader asks for a file or a variable.
 */
export class CurrentNodeSettings extends Context.Reference<NodeSettings>(
  "@maiaos/node/settings/NodeSettings",
  { defaultValue: () => defaultNodeSettings },
) {}

const CANARY_VERSION = /^(\d+\.\d+\.\d+)-canary\.([1-9][0-9]*)$/u;

/**
 * Whether this build still reads an alias that records `lastCanary`: the
 * canaries of `DEPRECATED_VARIABLES_CANARY_LINE` up to and including it, and
 * the `0.0.0` of a build from source. Any other version ignores it.
 */
export const aliasHonored = (version: string, lastCanary: number): boolean => {
  if (version === "0.0.0") return true;
  const [, line, canary] = CANARY_VERSION.exec(version) ?? [];
  return (
    line === DEPRECATED_VARIABLES_CANARY_LINE && Number(canary) <= lastCanary
  );
};

/** `maxActiveSessions` is `max_active_sessions` in the file. */
const fileKey = (key: string) =>
  key.replaceAll(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);

const deprecationWarning = ({ key, variable }: DeprecatedVariable) =>
  `${variable} is deprecated and a later canary ignores it. It still wins over node.${fileKey(key)} in config.toml for now; set node.${fileKey(key)} in config.toml and unset ${variable}.`;

const invalid = (message: string) =>
  makeNodeRuntimeError("configuration_invalid", message);

type Reading = Option.Option<boolean | number | string>;

const readTyped = (
  variable: string,
  config: Config.Config<boolean | number | string>,
  complaint: string,
): Effect.Effect<Reading, NodeRuntimeError> =>
  Config.option(config).pipe(
    Effect.mapError(() => invalid(`${variable} ${complaint}`)),
  );

/**
 * A switch fails closed: the exact word turns the mode on, and a variable
 * that holds nothing, or that the provider cannot read, turns it off.
 */
const readSwitch = ({
  kind,
  variable,
}: DeprecatedVariable): Effect.Effect<Reading> => {
  const [word, off] = kind === "on" ? ["on", "off"] : ["enabled", "disabled"];
  return Config.option(Config.String(variable)).pipe(
    Effect.map(Option.map((text) => (text === word ? word : off))),
    Effect.orElseSucceed(() => Option.some(off)),
  );
};

const isSwitch = ({ kind }: DeprecatedVariable) =>
  kind === "enabled" || kind === "on";

/** The variable's value for its setting; `None` when the variable is unset. */
const readVariable = (
  deprecated: DeprecatedVariable,
): Effect.Effect<Reading, NodeRuntimeError> => {
  const { kind, variable } = deprecated;
  switch (kind) {
    case "boolean":
      return readTyped(
        variable,
        Config.Boolean(variable),
        "must be a boolean.",
      );
    case "integer":
      return readTyped(variable, Config.Int(variable), "must be an integer.");
    case "number":
      return readTyped(variable, Config.Number(variable), "must be a number.");
    case "text":
      return readTyped(variable, Config.String(variable), "could not be read.");
    case "enabled":
    case "on":
      return readSwitch(deprecated);
  }
};

const environmentProvider = (
  environment: Readonly<Record<string, string>> | undefined,
  preserveEmptyStrings: boolean,
) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnv({
      ...(environment === undefined ? {} : { env: environment }),
      preserveEmptyStrings,
    }),
  );

type Used = {
  readonly value: boolean | number | string;
  readonly variable: DeprecatedVariable;
};

/** The listed variables that the environment holds, in registry order. */
const readUsed = (
  listed: readonly DeprecatedVariable[],
  environment: Readonly<Record<string, string>> | undefined,
): Effect.Effect<readonly Used[], NodeRuntimeError> =>
  Effect.forEach(listed, (variable) =>
    readVariable(variable).pipe(
      Effect.provide(environmentProvider(environment, isSwitch(variable))),
      Effect.map(Option.map((value) => ({ value, variable }))),
    ),
  ).pipe(
    Effect.map((readings) =>
      readings.flatMap((entry) => Option.toArray(entry)),
    ),
  );

type Problem = { readonly key: string; readonly message: string };

/** One line per refused key, named by the variable that set it, else by its file key. */
const problemMessage = (used: readonly Used[], problems: readonly Problem[]) =>
  problems
    .map(({ key, message }) => {
      const name =
        used.find(({ variable }) => variable.key === key)?.variable.variable ??
        `node.${fileKey(key)}`;
      return `${name}: ${message}`;
    })
    .join("\n");

/** The deprecated variables that a build of this version still reads. */
const honoredBy = (version: string) =>
  DEPRECATED_VARIABLES.filter(({ lastCanary }) =>
    aliasHonored(version, lastCanary),
  );

/**
 * The `[node]` settings with the deprecated variables applied. Each variable
 * that the environment holds wins over the file and adds one warning that
 * names it. A build reads a variable up to its own last canary; after it, or
 * for a version that is not a canary of the 0.1.0 line, the Node ignores it
 * and warns of none. A variable whose value the schema refuses fails as
 * `configuration_invalid`, naming the variable and never its value.
 */
export const resolveNodeSettings = (input: {
  readonly environment?: Readonly<Record<string, string>>;
  readonly file: NodeSettings;
  readonly version: string;
}): Effect.Effect<
  { readonly settings: NodeSettings; readonly warnings: readonly string[] },
  NodeRuntimeError
> =>
  Effect.gen(function* () {
    const used = yield* readUsed(honoredBy(input.version), input.environment);
    if (used.length === 0) return { settings: input.file, warnings: [] };
    const checked = checkNodeSettings({
      ...input.file,
      ...Object.fromEntries(
        used.map(({ value, variable }) => [variable.key, value]),
      ),
    });
    if (checked.problems !== undefined) {
      return yield* Effect.fail(
        invalid(problemMessage(used, checked.problems)),
      );
    }
    return {
      settings: checked.settings,
      warnings: used.map(({ variable }) => deprecationWarning(variable)),
    };
  });
