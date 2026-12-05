import {
  EXECUTOR_IDS,
  SESSION_EFFORT_LEVELS,
  type SessionCreateParameters,
} from "@maiaos/sdk";

import { CliArgumentError } from "./arguments.js";

export const LABEL_OPTION: ReadonlySet<string> = new Set(["--label"]);

/** Each `--label` takes one pair: the parser joins repeats with commas, so a comma inside one would pass as two. */
export const requireOneLabelPerOption = (tokens: readonly string[]): void => {
  const given = tokens.flatMap((token, index) => {
    if (tokens[index - 1] === "--label") return [token];
    return token.startsWith("--label=") ? [token.slice("--label=".length)] : [];
  });
  if (given.some((value) => value.includes(",")))
    throw new CliArgumentError(
      "Option '--label' takes one key=value; repeat the option for more.",
    );
};

/**
 * `--label key=value`, repeated: the parser joins repeats with commas, which
 * a label value cannot contain. The protocol schema checks each key and value.
 */
export const readLabels = (
  value: string | undefined,
): { readonly labels?: Readonly<Record<string, string>> } => {
  if (value === undefined) return {};
  const pairs = value.split(",").map((pair): readonly [string, string] => {
    const separator = pair.indexOf("=");
    if (separator < 1)
      throw new CliArgumentError("Option '--label' takes key=value.");
    return [pair.slice(0, separator), pair.slice(separator + 1)];
  });
  const duplicate = pairs.find(
    ([key], index) => pairs.findIndex(([other]) => other === key) !== index,
  );
  if (duplicate !== undefined)
    throw new CliArgumentError(`Label '${duplicate[0]}' is given twice.`);
  return { labels: Object.fromEntries(pairs) };
};

/**
 * `--role` bounds what the Session's own credential reaches. Without it the
 * Node picks the role: `orchestrator` for a Session a person creates,
 * `worker` for an adopted or attached one (D-480).
 */
export const readSessionRole = (
  value: string | undefined,
): { readonly role?: "orchestrator" | "worker" } => {
  if (value === undefined) return {};
  if (value === "worker" || value === "orchestrator") return { role: value };
  throw new CliArgumentError("Option '--role' must be worker or orchestrator.");
};

/** `--name` is an alias of `--title`; naming a Session both ways is a usage error. */
export const readSessionTitle = (
  options: ReadonlyMap<string, string>,
): string | undefined => {
  if (options.has("--name") && options.has("--title"))
    throw new CliArgumentError("Use one of '--name' or '--title'.");
  return options.get("--title") ?? options.get("--name");
};

const EFFORT_LEVELS = SESSION_EFFORT_LEVELS[EXECUTOR_IDS.codex];

/** `--effort` passes a level through unchanged; the executor decides which it supports. */
export const readEffort = (
  value: string | undefined,
): SessionCreateParameters["effort"] => {
  if (value === undefined) return;
  const level = EFFORT_LEVELS.find((candidate) => candidate === value);
  if (level !== undefined) return level;
  throw new CliArgumentError(
    `Option '--effort' must be ${EFFORT_LEVELS.slice(0, -1).join(", ")} or ${EFFORT_LEVELS.at(-1) ?? "ultra"}.`,
  );
};
