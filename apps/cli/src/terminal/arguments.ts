import type { LiveTerminalCloseParameters } from "@maiaos/sdk";
import {
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_CONTROLLER_LEASE_MS,
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_INPUT_SEQUENCE,
  MAX_TERMINAL_ROWS,
  MIN_TERMINAL_COLUMNS,
  MIN_TERMINAL_CONTROLLER_LEASE_MS,
  MIN_TERMINAL_ROWS,
} from "@maiaos/sdk";

import {
  CliArgumentError,
  type ParsedOptions,
} from "../command-line/arguments.js";

const MAX_SIGNED_SQLITE_INTEGER = 9_223_372_036_854_775_807n;

const requiredOption = (parsed: ParsedOptions, name: string): string => {
  const value = parsed.options.get(name);
  if (value === undefined) {
    throw new CliArgumentError(`Option '${name}' is required.`);
  }
  return value;
};

const readBoundedInteger = (
  value: string,
  bounds: {
    readonly maximum: number;
    readonly minimum: number;
    readonly name: string;
  },
): number => {
  const { maximum, minimum, name } = bounds;
  if (!/^[1-9]\d*$/u.test(value)) {
    throw new CliArgumentError(
      `Option '${name}' must be an integer from ${String(minimum)} to ${String(maximum)}.`,
    );
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new CliArgumentError(
      `Option '${name}' must be an integer from ${String(minimum)} to ${String(maximum)}.`,
    );
  }
  return parsed;
};

const readRevision = (value: string, name: string): string => {
  if (
    !/^(?:0|[1-9]\d*)$/u.test(value) ||
    BigInt(value) > MAX_SIGNED_SQLITE_INTEGER
  ) {
    throw new CliArgumentError(
      `Option '${name}' must be a non-negative signed 64-bit integer.`,
    );
  }
  return value;
};

export const readTerminalColumns = (
  value: string | undefined,
  fallback?: number,
): number =>
  readBoundedInteger(value ?? String(fallback), {
    maximum: MAX_TERMINAL_COLUMNS,
    minimum: MIN_TERMINAL_COLUMNS,
    name: "--columns",
  });

export const readTerminalRows = (
  value: string | undefined,
  fallback?: number,
): number =>
  readBoundedInteger(value ?? String(fallback), {
    maximum: MAX_TERMINAL_ROWS,
    minimum: MIN_TERMINAL_ROWS,
    name: "--rows",
  });

export const readTerminalGeneration = (parsed: ParsedOptions): number =>
  readBoundedInteger(requiredOption(parsed, "--terminal-generation"), {
    maximum: MAX_TERMINAL_GENERATION,
    minimum: 1,
    name: "--terminal-generation",
  });

export const readTerminalLeaseDuration = (parsed: ParsedOptions): number =>
  readBoundedInteger(requiredOption(parsed, "--lease-ms"), {
    maximum: MAX_TERMINAL_CONTROLLER_LEASE_MS,
    minimum: MIN_TERMINAL_CONTROLLER_LEASE_MS,
    name: "--lease-ms",
  });

export const readTerminalInputSequence = (parsed: ParsedOptions): number =>
  readBoundedInteger(requiredOption(parsed, "--input-sequence"), {
    maximum: MAX_TERMINAL_INPUT_SEQUENCE,
    minimum: 1,
    name: "--input-sequence",
  });

export const readTerminalExpectedRevision = (parsed: ParsedOptions): string =>
  readRevision(
    requiredOption(parsed, "--expected-revision"),
    "--expected-revision",
  );

export type TerminalControllerFenceInput = Omit<
  LiveTerminalCloseParameters,
  "commandId"
>;

export const readTerminalControllerFence = (
  parsed: ParsedOptions,
  terminalId: string,
): TerminalControllerFenceInput => {
  const terminalGeneration = readTerminalGeneration(parsed);
  return {
    controller: {
      epoch: readRevision(
        requiredOption(parsed, "--controller-epoch"),
        "--controller-epoch",
      ),
      expiresAt: requiredOption(parsed, "--controller-expires-at"),
      id: requiredOption(parsed, "--controller-id"),
      revision: readRevision(
        requiredOption(parsed, "--controller-revision"),
        "--controller-revision",
      ),
      terminalGeneration,
      terminalId,
    },
    expectedTerminalRevision: readTerminalExpectedRevision(parsed),
    terminalId,
  };
};

export const terminalControllerFenceOptionNames = [
  "--command-id",
  "--controller-epoch",
  "--controller-expires-at",
  "--controller-id",
  "--controller-revision",
  "--expected-revision",
  "--terminal-generation",
] as const;
