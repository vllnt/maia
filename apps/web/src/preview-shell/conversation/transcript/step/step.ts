import type { ConversationMessage } from "../../..";

/** A tool the agent ran, as the transcript holds it. */
export type ToolStep = Extract<ConversationMessage, { kind: "tool" }>;

/** The icon of a step: what kind of work the tool did. */
export type StepKind = "file" | "search" | "terminal" | "tool";

/** How a step row reads: its icon, its verb and what it acted on. */
export type StepLabel = {
  readonly kind: StepKind;
  readonly target: string;
  readonly verb: string;
};

/** The verb and icon of the tools a person knows by what they do. */
const KNOWN: Readonly<
  Record<string, Pick<StepLabel, "kind" | "verb"> | undefined>
> = {
  ["Bash"]: { kind: "terminal", verb: "Ran" },
  command: { kind: "terminal", verb: "Ran" },
  ["Edit"]: { kind: "file", verb: "Edited" },
  ["file_change"]: { kind: "file", verb: "Edited" },
  ["Glob"]: { kind: "search", verb: "Searched" },
  ["Grep"]: { kind: "search", verb: "Searched" },
  ["MultiEdit"]: { kind: "file", verb: "Edited" },
  ["Read"]: { kind: "file", verb: "Read" },
  ["web_search"]: { kind: "search", verb: "Searched" },
  ["WebSearch"]: { kind: "search", verb: "Searched" },
  ["Write"]: { kind: "file", verb: "Edited" },
};

/** A tool's name as words: `secret_request` and `secretRequest` read "Secret request". */
const words = (name: string): string => {
  const spaced = name
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replaceAll(/[_-]+/gu, " ")
    .trim()
    .toLowerCase();
  return spaced === ""
    ? name
    : `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
};

/** An MCP tool's server and tool: `mcp__<server>__<tool>`, or Codex's `<server>.<tool>`. */
const mcpParts = (name: string) => {
  const match =
    /^mcp__(?<server>.+?)__(?<tool>.+)$/u.exec(name) ??
    /^(?<server>[\w-]+)\.(?<tool>[\w-]+)$/u.exec(name);
  const { server, tool } = match?.groups ?? {};
  return server === undefined || tool === undefined
    ? undefined
    : { server, tool };
};

/** The first line of the output with text, without the tool's own name, which the history puts first. */
const firstLine = (name: string, output: string): string => {
  const line =
    output
      .split("\n")
      .map((text) => text.trim())
      .find((text) => text !== "") ?? "";
  if (line === name) return "";
  return line.startsWith(`${name} `) ? line.slice(name.length + 1) : line;
};

/**
 * How a step row names a tool call: a verb a person reads ("Ran",
 * "Edited", "Read", "Searched", or the tool's name in words) and what it
 * acted on, the MCP server or the first line of its output. The raw name
 * stays in the row's detail.
 */
export const stepLabelOf = (name: string, output: string): StepLabel => {
  const mcp = mcpParts(name);
  if (mcp !== undefined)
    return { kind: "tool", target: mcp.server, verb: words(mcp.tool) };
  const known = KNOWN[name];
  return {
    kind: known?.kind ?? "tool",
    target: firstLine(name, output),
    verb: known?.verb ?? words(name),
  };
};

/** The fewest succeeded steps of one turn that fold into one "N steps" row. */
export const GROUP_MIN = 3;

/**
 * Whether a step may fold into a group: the Node observed it succeed in a
 * turn it names, and its output holds no HTML preview. A failed or
 * unknown step always shows.
 */
export const foldable = (
  step: ToolStep,
  previews: (text: string) => boolean,
): boolean =>
  step.outcome === "succeeded" &&
  step.turnId !== undefined &&
  !previews(step.output);
