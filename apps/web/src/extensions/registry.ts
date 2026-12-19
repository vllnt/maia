import board from "@maiaos/extensions/maia/board/extension.json";
import boardView from "@maiaos/extensions/maia/board/views/board.json";

/** One extension the shell holds: its manifest's id and title, and each view it declares, by path. */
export type ShellExtension = {
  readonly id: string;
  readonly title: string;
  readonly views: Readonly<Record<string, unknown>>;
};

/** The Board extension: the Tasks rail row and page show while active. */
export const BOARD_EXTENSION = board.id;

/**
 * Every extension the shell holds, listed statically: nothing loads at
 * runtime. An extension's folder under `extensions/` and its line here
 * come together; the registry test checks that they do.
 */
export const SHELL_EXTENSIONS: readonly ShellExtension[] = [
  {
    id: board.id,
    title: board.title,
    views: { "views/board.json": boardView },
  },
];

/** The extensions the shell turns off: none today. */
export const DISABLED_EXTENSIONS: readonly string[] = [];

/** The active extensions: the registry, less each one `disabled` names. */
export const activeExtensions = (
  registry: readonly ShellExtension[],
  disabled: readonly string[],
): readonly ShellExtension[] =>
  registry.filter(({ id }) => !disabled.includes(id));
