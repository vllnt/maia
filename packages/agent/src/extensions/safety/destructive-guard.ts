import { dirname, resolve } from "node:path";

const COMMAND_SEPARATOR = new Set(["&&", "||", ";", "|"]);
const WHOLE_CONTENT_SUFFIX = /\/(?:\*|\.\*|\{\*,\.\*\})\/?$/gu;
const RECURSIVE_OPTION = /^-(?:[A-Za-z]*[rR][A-Za-z]*|-recursive)$/u;

export type DestructiveCommandInput = {
  readonly command: string;
  readonly cwd: string;
  readonly homeDir: string;
  readonly uid?: number;
};

export type DestructiveOperation = "find" | "rm";
export type GuardReasonCode =
  "PARSER_DEPTH_EXCEEDED" | "PROTECTED_ROOT_ERASURE";

export type GuardDecision =
  | { readonly decision: "allow" }
  | {
      readonly decision: "block";
      readonly operation: DestructiveOperation;
      readonly reasonCode: GuardReasonCode;
    };

type CommandInspection = {
  readonly commandIndex: number;
  readonly cwd: string;
  readonly homeDirectory: string;
  readonly tokens: readonly string[];
};

const allow = (): GuardDecision => ({ decision: "allow" });

const block = (operation: DestructiveOperation): GuardDecision => ({
  decision: "block",
  operation,
  reasonCode: "PROTECTED_ROOT_ERASURE",
});

const tokenize = (command: string): readonly string[] =>
  command
    .replaceAll(/([;&|()])/gu, " $1 ")
    .split(/\s+/u)
    .filter(Boolean)
    .map((token) => token.replaceAll(/^['"]|['"]$/gu, ""));

const addProtectedAncestors = (
  roots: Set<string>,
  current: string,
): ReadonlySet<string> => {
  roots.add(current);
  return current === "/"
    ? roots
    : addProtectedAncestors(roots, dirname(current));
};

const protectedRoots = (homeDirectory: string): ReadonlySet<string> =>
  addProtectedAncestors(
    new Set<string>(["/", "/root"]),
    resolve(homeDirectory),
  );

const expandHome = (target: string, homeDirectory: string): string => {
  if (target === "~" || target.startsWith("~/")) {
    return `${homeDirectory}${target.slice(1)}`;
  }
  if (target === "$HOME" || target.startsWith("$HOME/")) {
    return `${homeDirectory}${target.slice(5)}`;
  }
  if (target === "${HOME}" || target.startsWith("${HOME}/")) {
    return `${homeDirectory}${target.slice(7)}`;
  }
  return target;
};

const targetsProtectedRoot = (
  target: string,
  input: Pick<CommandInspection, "cwd" | "homeDirectory">,
): boolean => {
  const expanded = expandHome(target, input.homeDirectory).replaceAll(
    WHOLE_CONTENT_SUFFIX,
    "",
  );
  if (/[*?[\]]/u.test(expanded)) return false;
  return protectedRoots(input.homeDirectory).has(
    resolve(input.cwd, expanded || "/"),
  );
};

const commandEnd = (tokens: readonly string[], start: number): number => {
  const separator = tokens.findIndex(
    (token, index) => index >= start && COMMAND_SEPARATOR.has(token),
  );
  return separator < 0 ? tokens.length : separator;
};

const commandArguments = (input: CommandInspection): readonly string[] =>
  input.tokens.slice(
    input.commandIndex + 1,
    commandEnd(input.tokens, input.commandIndex + 1),
  );

const inspectRm = (input: CommandInspection): GuardDecision => {
  const tokens = commandArguments(input);
  if (!tokens.some((token) => RECURSIVE_OPTION.test(token))) return allow();
  const targets = tokens.filter(
    (token) => token !== "--" && !token.startsWith("-"),
  );
  return targets.some((target) => targetsProtectedRoot(target, input))
    ? block("rm")
    : allow();
};

const inspectFind = (input: CommandInspection): GuardDecision => {
  const tokens = commandArguments(input);
  if (!tokens.includes("-delete")) return allow();
  const startPoints = tokens.filter(
    (token) => token !== "--" && !token.startsWith("-"),
  );
  const targets = startPoints.length === 0 ? ["."] : startPoints;
  return targets.some((target) => targetsProtectedRoot(target, input))
    ? block("find")
    : allow();
};

const inspectToken = (input: {
  readonly command: DestructiveCommandInput;
  readonly commandIndex: number;
  readonly token: string;
  readonly tokens: readonly string[];
}): GuardDecision => {
  const executable = input.token.split("/").at(-1);
  const inspection = {
    commandIndex: input.commandIndex,
    cwd: input.command.cwd,
    homeDirectory: input.command.homeDir,
    tokens: input.tokens,
  };
  if (executable === "rm") return inspectRm(inspection);
  if (executable === "find") return inspectFind(inspection);
  return allow();
};

export const inspectDestructiveCommand = (
  input: DestructiveCommandInput,
): GuardDecision => {
  if (!/\b(?:find|rm)\b/u.test(input.command)) return allow();
  const tokens = tokenize(input.command);
  return (
    tokens
      .map((token, commandIndex) =>
        inspectToken({ command: input, commandIndex, token, tokens }),
      )
      .find((decision) => decision.decision === "block") ?? allow()
  );
};
