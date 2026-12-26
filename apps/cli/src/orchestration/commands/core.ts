import {
  CliArgumentError,
  type parseOptions,
  readExpectedRevision,
} from "../../command-line/index.js";

export type Parsed = ReturnType<typeof parseOptions>;

export const requireOption = (parsed: Parsed, name: string): string => {
  const value = parsed.options.get(name);
  if (value === undefined) {
    throw new CliArgumentError(`Option '${name}' is required.`);
  }
  return value;
};

export const coordinatorEpoch = (parsed: Parsed): 1 => {
  if (requireOption(parsed, "--coordinator-epoch") !== "1") {
    throw new CliArgumentError(
      "Option '--coordinator-epoch' must be exactly 1 for local v1.",
    );
  }
  return 1;
};

export const revision = (parsed: Parsed, name: string): string =>
  readExpectedRevision(requireOption(parsed, name));

export const mutationCommandId = (parsed: Parsed) => {
  const commandId = parsed.options.get("--command-id");
  return commandId === undefined ? {} : { commandId };
};
