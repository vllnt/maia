import {
  BOARD_TASK_PRIORITIES,
  type BoardTaskPriority,
  MAX_BOARD_LEASE_SECONDS,
  MIN_BOARD_LEASE_SECONDS,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  LABEL_OPTION,
  type ParsedOptions,
  parseOptionsWith,
  readDuration,
  readExpectedRevision,
  readLabels,
  requireOneLabelPerOption,
} from "../../command-line/input/index.js";
import { commandIdentifier } from "../../local-node/index.js";

/** Every change names its command and may name the agent acting for the principal. */
export const CHANGE_OPTIONS = ["--as", "--command-id"] as const;
/** `--label` and `--needs` repeat; the parser joins repeats with commas. */
const REPEATABLE: ReadonlySet<string> = new Set([...LABEL_OPTION, "--needs"]);

/**
 * The options and positionals of one leaf. As elsewhere in the CLI, a `--`
 * ends the options and the tokens after it are positional, so
 * `maia board post dev -- "--- notes"` posts a text that starts with `--`.
 */
export const parse = (
  tokens: readonly string[],
  allowed: readonly string[],
  flags: readonly string[] = [],
): ParsedOptions => {
  const end = tokens.indexOf("--");
  const head = end === -1 ? tokens : tokens.slice(0, end);
  requireOneLabelPerOption(head);
  const parsed = parseOptionsWith(head, {
    allowed: new Set(allowed),
    allowedFlags: new Set(flags),
    repeatable: REPEATABLE,
  });
  return end === -1
    ? parsed
    : {
        ...parsed,
        positionals: [...parsed.positionals, ...tokens.slice(end + 1)],
      };
};

export const requireOption = (
  options: ParsedOptions["options"],
  name: string,
) => {
  const value = options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

/** `--label key=value`, repeated, as the board's ordered label list. */
export const labelsOf = (options: ParsedOptions["options"]) => {
  const { labels } = readLabels(options.get("--label"));
  return labels === undefined
    ? {}
    : {
        labels: Object.entries(labels).map(([key, value]) => ({ key, value })),
      };
};

export const leaseOf = (options: ParsedOptions["options"]) => {
  const lease = options.get("--lease");
  return lease === undefined
    ? {}
    : {
        leaseSeconds: readDuration(lease, "--lease", {
          max: MAX_BOARD_LEASE_SECONDS,
          min: MIN_BOARD_LEASE_SECONDS,
        }),
      };
};

export const agentOf = (options: ParsedOptions["options"]) => {
  const as = options.get("--as");
  return as === undefined ? {} : { as };
};

/** The parsed change with its command ID first: the caller's, or a fresh one. */
export const change = <TInput extends object>(
  options: ParsedOptions["options"],
  input: TInput,
) =>
  Effect.map(commandIdentifier(options.get("--command-id")), (commandId) => ({
    commandId,
    ...agentOf(options),
    ...input,
  }));

/** `--needs <task-id>`, repeated: the tasks to wait on, in order; the protocol schema checks each id. */
export const needsOf = (options: ParsedOptions["options"]) => {
  const needs = options.get("--needs");
  return needs === undefined ? {} : { needs: needs.split(",") };
};

const PRIORITIES: ReadonlySet<string> = new Set(BOARD_TASK_PRIORITIES);

const isPriority = (value: string): value is BoardTaskPriority =>
  PRIORITIES.has(value);

/** `--priority urgent|high|normal|low`; a task without one is normal. */
export const priorityOf = (options: ParsedOptions["options"]) => {
  const priority = options.get("--priority");
  if (priority === undefined) return {};
  if (!isPriority(priority))
    throw new CliArgumentError(
      `Option '--priority' must be ${BOARD_TASK_PRIORITIES.join(", ")}.`,
    );
  return { priority };
};

/** A task's first revision is 1, and the Node's schema refuses 0; the CLI refuses it first, in its own words, before it reads a token or sends a request. */
export const readTaskRevision = (options: ParsedOptions["options"]): string => {
  const value = options.get("--expected-revision");
  if (value !== undefined && !/^[1-9]\d*$/u.test(value))
    throw new CliArgumentError(
      "Option '--expected-revision' must be a positive signed 64-bit integer.",
    );
  return readExpectedRevision(value);
};
