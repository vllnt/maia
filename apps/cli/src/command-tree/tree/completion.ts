import { commandTree, type TreeNode, treeNodes } from "./tree.js";

const SHELLS = ["bash", "zsh", "fish"] as const;

export type CompletionShell = (typeof SHELLS)[number];

const SHELL_NAMES: ReadonlySet<string> = new Set(SHELLS);

export const isCompletionShell = (
  value: string | undefined,
): value is CompletionShell => value !== undefined && SHELL_NAMES.has(value);

/** Every node with children: its path and the words that may follow it. */
const groups = (): readonly (readonly [string, string])[] =>
  [commandTree(), ...treeNodes()]
    .filter((node: TreeNode) => node.children.length > 0)
    .map((node) => [
      node.path.join(" "),
      node.children.map((child) => child.name).join(" "),
    ]);

const bash = (): string =>
  [
    "_maia() {",
    '  local path="${COMP_WORDS[*]:1:COMP_CWORD-1}" words=""',
    '  case "$path" in',
    ...groups().map(([path, words]) => `    "${path}") words="${words}" ;;`),
    "  esac",
    '  COMPREPLY=($(compgen -W "$words" -- "${COMP_WORDS[COMP_CWORD]}"))',
    "}",
    "complete -F _maia maia",
    "",
  ].join("\n");

const fish = (): string =>
  [
    "function __maia_path",
    "  string join ' ' (commandline -opc)[2..-1]",
    "end",
    ...groups().map(
      ([path, words]) =>
        `complete -c maia -f -n 'test "(__maia_path)" = "${path}"' -a '${words}'`,
    ),
    "",
  ].join("\n");

/** A static script completing command paths, generated from the tree. */
export const completionScript = (shell: CompletionShell): string => {
  if (shell === "fish") return fish();
  return shell === "zsh"
    ? `autoload -U +X bashcompinit && bashcompinit\n${bash()}`
    : bash();
};
