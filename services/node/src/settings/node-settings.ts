import {
  type MaiaConfig,
  type NodeSettings,
  parseMaiaConfig,
} from "@maiaos/agent/config";
import { Context } from "effect";

/** Every `[node]` key at its default, from the one schema. */
export const defaultNodeSettings: NodeSettings = parseMaiaConfig({
  file: "config.toml",
  text: "",
}).node;

/**
 * The `[node]` settings of this process. `withProcessSettings` provides the
 * value of `config.toml` once at start; a test, or a caller that provides
 * nothing, gets the defaults, so no reader asks for a file.
 */
export class CurrentNodeSettings extends Context.Reference<NodeSettings>(
  "@maiaos/node/settings/NodeSettings",
  { defaultValue: () => defaultNodeSettings },
) {}

/** The `[agent]` table of `config.toml`. */
export type AgentSettings = MaiaConfig["agent"];

/**
 * The `[agent]` settings of this process, provided by `withProcessSettings`
 * like `CurrentNodeSettings`: `model` is the model a provider pool prefers.
 */
export class CurrentAgentSettings extends Context.Reference<AgentSettings>(
  "@maiaos/node/settings/AgentSettings",
  { defaultValue: () => ({}) },
) {}

/** The `[runtime]` table of `config.toml`. */
export type RuntimeSettings = MaiaConfig["runtime"];

/**
 * The `[runtime]` settings of this process, provided by `withProcessSettings`
 * like `CurrentNodeSettings`. `root` moves every file of the profile under
 * `<root>/<hash>/`; unset, the Node uses the platform folders.
 */
export class CurrentRuntimeSettings extends Context.Reference<RuntimeSettings>(
  "@maiaos/node/settings/RuntimeSettings",
  { defaultValue: () => ({}) },
) {}
