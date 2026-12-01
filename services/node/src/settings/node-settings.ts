import { type NodeSettings, parseMaiaConfig } from "@maiaos/agent/config";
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
